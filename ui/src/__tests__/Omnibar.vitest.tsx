import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Omnibar } from "../components/Omnibar";
import { graphCenterId, graphModalOpen, setRelatedToTitle, setState, state } from "../store";
import { makeBookmark, makeFolder, mockTauri, resetMockTauri, resetStore } from "./mockTauri";
import { cleanupMounts, click, mount, mustQuery, setInputValue, settle } from "./testUtils";

describe("Omnibar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
    vi.useRealTimers();
  });

  it("updates stage title, nested folder breadcrumb, and singular/plural link counts", () => {
    setState((d) => {
      d.folders = [
        makeFolder({ id: 1, parentId: null, name: "Engineering" }),
        makeFolder({ id: 2, parentId: 1, name: "Frontend" }),
        makeFolder({ id: 3, parentId: 2, name: "Solid" }),
      ];
      d.bookmarks = [makeBookmark({ id: 1 })];
    });
    flush();

    const container = mount(() => <Omnibar />);
    const title = mustQuery(container, "#stage-title");
    const crumb = mustQuery(container, "#stage-breadcrumb");
    const count = mustQuery(container, "#stage-count-pill");

    expect(title.textContent).toBe("All Bookmarks");
    expect(crumb.classList.contains("hidden")).toBe(true);
    expect(count.textContent).toBe("1 link");

    setState((d) => {
      d.bookmarks = [];
      d.filter.collection = { type: "unfiled" };
    });
    flush();
    expect(title.textContent).toBe("Unfiled");
    expect(count.textContent).toBe("0 links");

    setState((d) => {
      d.filter.collection = { type: "untagged" };
    });
    flush();
    expect(title.textContent).toBe("Untagged");

    setState((d) => {
      d.filter.collection = { type: "recent" };
    });
    flush();
    expect(title.textContent).toBe("Recent");

    setState((d) => {
      d.filter.collection = { type: "trash" };
    });
    flush();
    expect(title.textContent).toBe("Trash");

    setState((d) => {
      d.bookmarks = [makeBookmark({ id: 1 }), makeBookmark({ id: 2 })];
      d.filter.collection = { type: "folder", value: 3 };
    });
    flush();
    expect(title.textContent).toBe("Solid");
    expect(crumb.classList.contains("hidden")).toBe(false);
    expect(crumb.textContent).toBe("Engineering / Frontend");
    expect(count.textContent).toBe("2 links");
  });

  it("debounces search input and refreshes immediately when cleared", async () => {
    const container = mount(() => <Omnibar />);
    const input = mustQuery<HTMLInputElement>(container, "#search-input");

    setInputValue(input, "rust");
    expect(state.filter.query).toBe("rust");
    expect(mockTauri.queryBookmarks).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(120);
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(1);

    setInputValue(input, "");
    await settle();
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(2);
  });

  it("renders and removes active lens chips for folder, related, domain, query tokens, and tags", async () => {
    setState((d) => {
      d.folders = [makeFolder({ id: 5, name: "Docs" })];
      d.filter = {
        collection: { type: "folder", value: 5 },
        query: "is:linked has:broken-links solid",
        tags: ["ui"],
        domain: "solidjs.com",
        relatedTo: 9,
      };
    });
    setRelatedToTitle("Core Guide");
    flush();

    const container = mount(() => <Omnibar />);
    const lensBar = mustQuery(container, "#lens-bar");
    expect(lensBar.classList.contains("hidden")).toBe(false);

    const chipByText = (prefix: string) => {
      const chip = Array.from(container.querySelectorAll<HTMLButtonElement>(".lens-chip")).find(
        (b) => b.textContent?.includes(prefix),
      );
      if (!chip) throw new Error(`Missing chip containing "${prefix}"`);
      return chip;
    };

    click(chipByText("folder:Docs"));
    expect(state.filter.collection).toEqual({ type: "all" });

    click(chipByText("related: Core Guide"));
    expect(state.filter.relatedTo).toBeNull();

    click(chipByText("site:solidjs.com"));
    expect(state.filter.domain).toBeNull();

    click(chipByText("is:linked"));
    expect(state.filter.query).not.toContain("is:linked");
    expect(state.filter.query).toContain("has:broken-links");

    click(chipByText("has:broken-links"));
    expect(state.filter.query).toBe("solid");

    click(chipByText("#ui"));
    expect(state.filter.tags).toEqual([]);

    setState((d) => {
      d.filter.tags = ["a"];
      d.filter.domain = "example.com";
    });
    flush();
    click(mustQuery(container, "#btn-clear-filters"));
    await settle();
    expect(state.filter).toEqual({
      collection: { type: "all" },
      query: "",
      tags: [],
      domain: null,
      relatedTo: null,
    });
    expect(lensBar.classList.contains("hidden")).toBe(true);
  });

  it("hides lens bar when browsing a folder alone and shows folder chip with other filters", () => {
    setState((d) => {
      d.folders = [makeFolder({ id: 5, name: "Docs" })];
      d.filter = {
        collection: { type: "folder", value: 5 },
        query: "",
        tags: [],
        domain: null,
        relatedTo: null,
      };
    });
    flush();

    const container = mount(() => <Omnibar />);
    const lensBar = mustQuery(container, "#lens-bar");
    expect(lensBar.classList.contains("hidden")).toBe(true);

    setState((d) => {
      d.filter.tags = ["ui"];
    });
    flush();
    expect(lensBar.classList.contains("hidden")).toBe(false);
    expect(lensBar.textContent).toContain("folder:Docs");
    expect(lensBar.textContent).toContain("#ui");
  });

  it("handles Inspect, New, Import, and two-step Empty Trash buttons", async () => {
    const container = mount(() => <Omnibar />);
    const inspectBtn = mustQuery<HTMLButtonElement>(container, "#btn-inspect");
    expect(inspectBtn.getAttribute("aria-pressed")).toBe("false");

    click(inspectBtn);
    expect(state.inspectorMode).toBe("edit");
    expect(inspectBtn.getAttribute("aria-pressed")).toBe("true");

    click(inspectBtn);
    expect(state.inspectorMode).toBe("closed");

    click(mustQuery(container, "#btn-new"));
    expect(state.inspectorMode).toBe("create");
    expect(mustQuery(container, "#btn-new").classList.contains("btn-primary")).toBe(true);
    expect(mustQuery(container, "#btn-import").classList.contains("btn-ghost")).toBe(true);

    click(mustQuery(container, "#btn-import"));
    await settle();
    expect(mockTauri.pickAndImportBookmarks).toHaveBeenCalledTimes(1);

    expect(container.querySelector("#btn-empty-trash")).toBeNull();
    setState((d) => {
      d.filter.collection = { type: "trash" };
      d.trashCount = 3;
    });
    flush();

    const emptyBtn = mustQuery<HTMLButtonElement>(container, "#btn-empty-trash");
    expect(emptyBtn.textContent).toBe("Empty Trash");

    click(emptyBtn);
    expect(mockTauri.emptyTrash).not.toHaveBeenCalled();
    expect(emptyBtn.textContent).toBe("Confirm empty");

    click(emptyBtn);
    await settle();
    expect(mockTauri.emptyTrash).toHaveBeenCalledTimes(1);
    expect(mockTauri.getOverview).toHaveBeenCalled();
  });

  it("opens neighborhood graph for selected bookmark and disables when none selected", () => {
    const container = mount(() => <Omnibar />);
    const graphBtn = mustQuery<HTMLButtonElement>(container, "#btn-stage-graph");
    expect(graphBtn.disabled).toBe(true);

    setState((d) => {
      d.bookmarks = [makeBookmark({ id: 42, title: "Graph Node" })];
      d.selectedIndex = 0;
    });
    flush();

    expect(graphBtn.disabled).toBe(false);
    click(graphBtn);
    expect(graphModalOpen()).toBe(true);
    expect(graphCenterId()).toBe(42);
  });
});
