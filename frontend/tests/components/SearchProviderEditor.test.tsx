import { describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "../mocks/server";
import { render, screen, waitFor } from "../test-utils";
import { SearchProviderEditor } from "@/components/settings/SearchProviderEditor";

const saved = {
  id: 301,
  name: "Torrents",
  host: "https://torrents.example/api",
  verify: true,
  categories: "7030",
  enabled: true,
  api_key_set: true,
  minimum_seeders: 0,
};

const field = () =>
  screen.getByRole<HTMLInputElement>("spinbutton", { name: "Minimum seeders" });
const save = () => screen.getByRole("button", { name: /^Save .*indexers$/ });

/** The bodies that the page saved. */
function saves() {
  const bodies: { providers: Record<string, unknown>[] }[] = [];
  server.use(
    http.put("/api/config/providers", async ({ request }) => {
      bodies.push((await request.json()) as (typeof bodies)[number]);
      return HttpResponse.json({ success: true });
    }),
  );
  return bodies;
}

describe("minimum seeders of a torrent indexer", () => {
  it("is saved with the indexer", async () => {
    const bodies = saves();
    const user = userEvent.setup();
    render(
      <SearchProviderEditor
        kind="torznab"
        initial={{ enabled: true, providers: [saved] }}
      />,
    );
    expect(field().value).toBe("0");

    await user.clear(field());
    await user.type(field(), "3");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].providers[0].minimum_seeders).toBe(3);
  });

  it("starts at 1 for an indexer that is added", async () => {
    const user = userEvent.setup();
    render(
      <SearchProviderEditor
        kind="torznab"
        initial={{ enabled: true, providers: [] }}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "Add Torznab indexer" }),
    );

    expect(field().value).toBe("1");
  });

  it("is not saved while it is empty or below 0", async () => {
    const bodies = saves();
    const user = userEvent.setup();
    render(
      <SearchProviderEditor
        kind="torznab"
        initial={{ enabled: true, providers: [saved] }}
      />,
    );

    for (const wrong of ["", "-1", "2.5"]) {
      await user.clear(field());
      if (wrong) await user.type(field(), wrong);
      await user.click(save());
    }

    expect(
      await screen.findAllByText(
        "Minimum seeders must be a whole number, 0 or more.",
      ),
    ).not.toHaveLength(0);
    expect(bodies).toHaveLength(0);
  });

  it("is not asked of a Usenet indexer", () => {
    render(
      <SearchProviderEditor
        kind="newznab"
        initial={{ enabled: true, providers: [{ ...saved, rss_uid: "1" }] }}
      />,
    );

    expect(screen.queryByLabelText(/Minimum seeders/)).toBeNull();
  });
});
