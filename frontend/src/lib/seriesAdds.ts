import { useSyncExternalStore } from "react";
import { apiRequest } from "@/lib/api";
import type { ComicAddedDetail } from "@/types/events";
import type { SeriesDetail } from "@/types/entities";

/**
 * The series this tab added from the Search page, by the search result's ID.
 *
 * Kept outside the page: a result list can re-sort, change page or go away
 * while the server still works through its queue of adds.
 */
export interface SeriesAdd {
  name: string;
  /** The series' ID in the library. A Metron result gets it with the answer. */
  libraryId: string;
  /**
   * Until the server answers the request: the reports that came meanwhile, by
   * library ID, as one of them may be for this add.
   */
  heard?: Record<string, "added" | "failed">;
  /** `failed` offers Add again, also when the server left a row behind. */
  state: "adding" | "added" | "failed";
}

let adds: ReadonlyMap<string, SeriesAdd> = new Map();
const listeners = new Set<() => void>();

function update(change: (next: Map<string, SeriesAdd>) => void) {
  const next = new Map(adds);
  change(next);
  adds = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSeriesAdd(resultId: string): SeriesAdd | undefined {
  return useSyncExternalStore(subscribe, () => adds.get(resultId));
}

export function startSeriesAdd(resultId: string, name: string) {
  update((next) =>
    next.set(resultId, {
      name,
      libraryId: resultId,
      heard: {},
      state: "adding",
    }),
  );
}

/** The server queued the add under `libraryId`. Returns the add as it is now. */
export function acceptSeriesAdd(resultId: string, libraryId: string) {
  const add = adds.get(resultId);
  if (!add) return undefined;
  const accepted: SeriesAdd = {
    name: add.name,
    libraryId,
    state: add.heard?.[libraryId] ?? add.state,
  };
  update((next) => next.set(resultId, accepted));
  return accepted;
}

/** The server refused the add. */
export function refuseSeriesAdd(resultId: string) {
  const add = adds.get(resultId);
  if (!add) return;
  update((next) =>
    next.set(resultId, { ...add, heard: undefined, state: "failed" }),
  );
}

/** Forget everything (tests). */
export function clearSeriesAdds() {
  update((next) => next.clear());
}

/** Forget the adds of series that were deleted from the library. */
export function forgetSeriesAdds(libraryIds: string[]) {
  update((next) => {
    for (const [resultId, add] of next) {
      if (libraryIds.includes(add.libraryId)) next.delete(resultId);
    }
  });
}

/** Forget failed adds, so that a later search shows what the server says. */
export function forgetFailedAdds() {
  update((next) => {
    for (const [resultId, add] of next) {
      if (add.state === "failed") next.delete(resultId);
    }
  });
}

/** Apply the server's report. Returns the add when it has just failed. */
export function settleSeriesAdd({ comicid, status }: ComicAddedDetail) {
  const state = status === "success" ? "added" : "failed";
  let failed: SeriesAdd | undefined;
  update((next) => {
    for (const [resultId, add] of next) {
      const isMatch = add.libraryId === comicid;
      if (!isMatch && !add.heard) continue;
      if (isMatch && state === "failed" && add.state !== state) failed = add;
      next.set(resultId, {
        ...add,
        state: isMatch ? state : add.state,
        heard: add.heard && { ...add.heard, [comicid]: state },
      });
    }
  });
  return failed;
}

/**
 * The reports of a lost connection never come, and a restart empties the
 * server's queue. Look up what was still running: a finished series counts as
 * added, any other offers Add again until its report does come.
 */
export async function recheckSeriesAdds() {
  // An unanswered request still gets its answer.
  const running = [...adds].filter(
    ([, add]) => !add.heard && add.state === "adding",
  );
  await Promise.all(
    running.map(async ([resultId, add]) => {
      let done = false;
      try {
        const { comic } = await apiRequest<SeriesDetail>(
          "GET",
          `/api/series/${add.libraryId}`,
        );
        const series = Array.isArray(comic) ? comic[0] : comic;
        done =
          !!series &&
          series.Status !== "Loading" &&
          !series.ComicName.startsWith("Fetch failed");
      } catch {
        // Not in the library, or not reachable.
      }
      // Unless its report came, or it was added again, during the lookup.
      if (adds.get(resultId) !== add) return;
      const state = done ? "added" : "failed";
      update((next) => next.set(resultId, { ...add, state }));
    }),
  );
}
