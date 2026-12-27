import { describe, expect, it } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "../mocks/server";
import { createMinimalProviders, render, screen } from "../test-utils";
import { useBulkDeleteSeries, useDeleteSeries } from "@/hooks/useSeries";
import SearchAddButton from "@/components/search/SearchAddButton";
import {
  forgetFailedAdds,
  recheckSeriesAdds,
  settleSeriesAdd,
  startSeriesAdd,
} from "@/lib/seriesAdds";
import type { SearchResult } from "@/types";

const wizard = {
  comicid: "18692",
  id: "18692",
  name: "Wizard",
} as SearchResult;

describe("SearchAddButton", () => {
  it("adds a comic straight into a chosen folder", async () => {
    let payload: unknown;
    server.use(
      http.post("/api/search/add", async ({ request }) => {
        payload = await request.json();
        return HttpResponse.json({ success: true, comicid: "18692" });
      }),
    );
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);

    await user.click(
      screen.getByRole("button", { name: "Add Wizard to a chosen folder" }),
    );
    await user.type(
      await screen.findByLabelText("Folder"),
      "/magazines/Wizard",
    );
    await user.click(screen.getByRole("button", { name: "Add comic" }));

    await waitFor(() =>
      expect(payload).toEqual({ id: "18692", folder: "/magazines/Wizard" }),
    );
    expect(
      await screen.findByText(
        "Wizard is being added to /magazines/Wizard. Please wait...",
      ),
    ).toBeTruthy();
  });

  it("keeps the folder dialog open with the reason a folder was refused", async () => {
    server.use(
      http.post("/api/search/add", () =>
        HttpResponse.json(
          {
            detail:
              "Folder must be inside a library root, not the root itself.",
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);

    await user.click(
      screen.getByRole("button", { name: "Add Wizard to a chosen folder" }),
    );
    await user.type(await screen.findByLabelText("Folder"), "/etc");
    await user.click(screen.getByRole("button", { name: "Add comic" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "inside a library root",
    );
    // Not in a message besides.
    expect(screen.getAllByText(/inside a library root,/).length).toBe(1);
    expect(
      screen.getByRole("dialog", { name: "Add Wizard to a folder" }),
    ).toBeTruthy();
  });

  it("still adds with one click and no folder", async () => {
    let payload: unknown;
    server.use(
      http.post("/api/search/add", async ({ request }) => {
        payload = await request.json();
        return HttpResponse.json({ success: true, comicid: "18692" });
      }),
    );
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);

    await user.click(screen.getByRole("button", { name: "Add Wizard" }));

    await waitFor(() => expect(payload).toEqual({ id: "18692" }));
  });

  /** The server's report that an add ended. */
  const report = (comicid: string, status: "success" | "failure") => {
    let failed: ReturnType<typeof settleSeriesAdd>;
    act(() => {
      failed = settleSeriesAdd({ comicid, comicname: "", status, message: "" });
    });
    return failed;
  };
  const accept = (comicid: string) =>
    server.use(
      http.post("/api/search/add", () =>
        HttpResponse.json({ success: true, comicid }),
      ),
    );
  const openLink = () => screen.queryByRole("link", { name: "Open Wizard" });

  it("stays on the page and links to the series once it is added", async () => {
    accept("18692");
    const path = window.location.pathname;
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);

    screen.getByRole("button", { name: "Add Wizard" }).focus();
    await user.keyboard("{Enter}");
    const adding = screen.getByRole("button", { name: "Adding Wizard" });
    expect(document.activeElement).toBe(adding);
    expect(adding.getAttribute("aria-disabled")).toBe("true");
    await screen.findByText("Adding comic...");

    expect(report("18692", "success")).toBeUndefined();
    expect(openLink()?.getAttribute("href")).toBe("/library/18692");
    expect(document.activeElement).toBe(openLink());
    expect(screen.getByText("In library")).toBeTruthy();
    expect(window.location.pathname).toBe(path);
  });

  it("sends one request however often Add is pressed", async () => {
    let requests = 0;
    server.use(
      http.post("/api/search/add", () => {
        requests += 1;
        return HttpResponse.json({ success: true, comicid: "18692" });
      }),
    );
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);
    await user.dblClick(screen.getByRole("button", { name: "Add Wizard" }));
    await user.click(screen.getByRole("button", { name: "Adding Wizard" }));
    await screen.findByText("Adding comic...");
    expect(requests).toBe(1);
  });

  it("remembers a running add when its row goes away and comes back", async () => {
    accept("18692");
    const user = userEvent.setup();
    const { unmount } = render(
      <SearchAddButton comic={wizard} contentType="comic" />,
    );
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    await screen.findByText("Adding comic...");
    unmount();

    // The server lists a series as in the library from the start of its add.
    const listed = { ...wizard, in_library: true };
    render(<SearchAddButton comic={listed} contentType="comic" />);
    expect(screen.getByRole("button", { name: "Adding Wizard" })).toBeTruthy();

    expect(report("18692", "failure")?.name).toBe("Wizard");
    expect(screen.getByRole("button", { name: "Add Wizard" })).toBeTruthy();
    // Told once.
    expect(report("18692", "failure")).toBeUndefined();
  });

  it.each(["before", "after"])(
    "follows a Metron result under its library ID when the report comes %s the answer",
    async (when) => {
      let answer = () => {};
      server.use(
        http.post("/api/search/add", async () => {
          await new Promise<void>((resolve) => (answer = resolve));
          return HttpResponse.json({ success: true, comicid: "18692" });
        }),
      );
      const metron = { ...wizard, comicid: "metron-7", id: "metron-7" };
      const user = userEvent.setup();
      render(<SearchAddButton comic={metron} contentType="comic" />);
      await user.click(screen.getByRole("button", { name: "Add Wizard" }));
      await waitFor(() => expect(answer.length).toBe(1));

      if (when === "before") report("18692", "success");
      expect(openLink()).toBeNull();
      answer();
      await screen.findByText("Adding comic...");
      if (when === "after") report("18692", "success");
      await waitFor(() =>
        expect(openLink()?.getAttribute("href")).toBe("/library/18692"),
      );
    },
  );

  it("offers Add again when the server refuses the add", async () => {
    server.use(
      http.post("/api/search/add-manga", () =>
        HttpResponse.json(
          { detail: "Already in the library" },
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="manga" />);
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    expect(await screen.findByText("Already in the library")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add Wizard" })).toBeTruthy();
  });

  it.each([
    ["deleted", useDeleteSeries, "18692"],
    ["deleted with others", useBulkDeleteSeries, ["5", "18692"]],
  ] as const)(
    "offers Add again once the series is %s",
    async (_how, useDelete, ids) => {
      accept("18692");
      const user = userEvent.setup();
      render(<SearchAddButton comic={wizard} contentType="comic" />);
      await user.click(screen.getByRole("button", { name: "Add Wizard" }));
      report("18692", "success");
      expect(openLink()).toBeTruthy();

      server.use(
        http.post("/api/series/bulk-delete", () =>
          HttpResponse.json({ success: true }),
        ),
      );
      const { result } = renderHook(() => useDelete(), {
        wrapper: createMinimalProviders(),
      });
      await act(() => result.current.mutateAsync(ids as never));
      expect(openLink()).toBeNull();
      expect(screen.getByRole("button", { name: "Add Wizard" })).toBeTruthy();
    },
  );

  /** Answers "Add" when the test asks for it. */
  const answerLater = (body: object, status = 200) => {
    let answer: (() => void) | undefined;
    server.use(
      http.post("/api/search/add", async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json(body as Record<string, unknown>, { status });
      }),
    );
    return async () => {
      await waitFor(() => expect(answer).toBeTruthy());
      answer!();
    };
  };
  const metron = { ...wizard, comicid: "metron-7", id: "metron-7" };

  it("shows a failure that was reported before the answer", async () => {
    const answer = answerLater({ success: true, comicid: "18692" });
    const user = userEvent.setup();
    render(<SearchAddButton comic={metron} contentType="comic" />);
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    report("18692", "failure");
    await answer();
    expect(await screen.findByText("Couldn't add Wizard")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add Wizard" })).toBeTruthy();
    expect(screen.queryByText("Adding comic...")).toBeNull();
  });

  it("doesn't take the report of an earlier add for this one", async () => {
    server.use(
      http.post("/api/search/add", async ({ request }) => {
        const { id } = (await request.json()) as { id: string };
        return HttpResponse.json({
          success: true,
          comicid: id === "5" ? "5" : "18692",
        });
      }),
    );
    const user = userEvent.setup();
    const other = { ...wizard, comicid: "5", id: "5", name: "Other" };
    render(
      <>
        <SearchAddButton comic={other} contentType="comic" />
        <SearchAddButton comic={metron} contentType="comic" />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Add Other" }));
    await screen.findByText("Adding comic...");
    report("18692", "failure");
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    await waitFor(() =>
      expect(screen.getAllByText("Adding comic...").length).toBe(2),
    );
    expect(screen.getByRole("button", { name: "Adding Wizard" })).toBeTruthy();
  });

  it("isn't mistaken for an add of the same series that failed before", async () => {
    const answer = answerLater({ success: true, comicid: "7" });
    const user = userEvent.setup();
    const { rerender } = render(
      <SearchAddButton key="m" comic={metron} contentType="comic" />,
    );
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    report("18692", "failure");
    await answer();
    await screen.findByText("Adding comic...");

    accept("18692");
    rerender(<SearchAddButton key="c" comic={wizard} contentType="comic" />);
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    await waitFor(() =>
      expect(screen.getAllByText("Adding comic...").length).toBe(2),
    );
    expect(screen.getByRole("button", { name: "Adding Wizard" })).toBeTruthy();
  });

  it("looks up an add although another one is reported meanwhile", async () => {
    accept("18692");
    server.use(
      http.get("/api/series/18692", () => {
        report("5", "success");
        return HttpResponse.json({
          comic: [{ Status: "Active", ComicName: "Wizard" }],
        });
      }),
    );
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    await screen.findByText("Adding comic...");
    await act(() => recheckSeriesAdds());
    expect(openLink()).toBeTruthy();
  });

  it("leaves a retry alone that starts during the lookup", async () => {
    accept("18692");
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    await screen.findByText("Adding comic...");
    server.use(
      http.get("/api/series/18692", () => {
        report("18692", "failure");
        startSeriesAdd("18692", "Wizard");
        return HttpResponse.json({ detail: "Not found" }, { status: 404 });
      }),
    );
    await act(() => recheckSeriesAdds());
    expect(screen.getByRole("button", { name: "Adding Wizard" })).toBeTruthy();
  });

  it.each([
    ["stayed", () => {}],
    ["left the page", forgetFailedAdds],
  ])(
    "says nothing of adding after a failure was shown, user %s",
    async (_how, leave) => {
      const answer = answerLater({ success: true, comicid: "18692" });
      const user = userEvent.setup();
      render(<SearchAddButton comic={wizard} contentType="comic" />);
      await user.click(screen.getByRole("button", { name: "Add Wizard" }));
      expect(report("18692", "failure")?.name).toBe("Wizard");
      act(leave);
      await answer();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByText("Adding comic...")).toBeNull();
      expect(screen.queryByText("Couldn't add Wizard")).toBeNull();
      expect(screen.getByRole("button", { name: "Add Wizard" })).toBeTruthy();
    },
  );

  it("waits for an unanswered request when the connection comes back", async () => {
    const answer = answerLater({ success: true, comicid: "18692" });
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    await act(() => recheckSeriesAdds());
    await answer();
    await screen.findByText("Adding comic...");
    expect(screen.getByRole("button", { name: "Adding Wizard" })).toBeTruthy();
  });

  it("keeps a report that comes while the add is looked up", async () => {
    accept("18692");
    server.use(
      http.get("/api/series/18692", () => {
        report("18692", "success");
        return HttpResponse.json({
          comic: [{ Status: "Loading", ComicName: "Wizard" }],
        });
      }),
    );
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);
    await user.click(screen.getByRole("button", { name: "Add Wizard" }));
    await screen.findByText("Adding comic...");
    await act(() => recheckSeriesAdds());
    expect(openLink()).toBeTruthy();
  });

  it("returns to the row after a folder is accepted", async () => {
    accept("18692");
    const user = userEvent.setup();
    render(<SearchAddButton comic={wizard} contentType="comic" />);
    await user.click(
      screen.getByRole("button", { name: "Add Wizard to a chosen folder" }),
    );
    await user.type(await screen.findByLabelText("Folder"), "/magazines/W");
    await user.click(screen.getByRole("button", { name: "Add comic" }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Adding Wizard",
      ),
    );
  });

  it.each(["closed the dialog", "left the page"])(
    "shows a refused folder after the user has %s",
    async (how) => {
      const answer = answerLater({ detail: "Not a library folder" }, 400);
      const user = userEvent.setup();
      const { rerender } = render(
        <SearchAddButton comic={wizard} contentType="comic" />,
      );
      await user.click(
        screen.getByRole("button", { name: "Add Wizard to a chosen folder" }),
      );
      await user.type(await screen.findByLabelText("Folder"), "/etc");
      await user.click(screen.getByRole("button", { name: "Add comic" }));
      if (how === "left the page") rerender(<p>Another page</p>);
      else await user.click(screen.getByRole("button", { name: "Cancel" }));
      await answer();
      expect(await screen.findByText("Not a library folder")).toBeTruthy();
    },
  );
});
