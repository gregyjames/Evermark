import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookmarkList } from "../components/BookmarkList";
import { relatedToTitle, setState, state, statusMessage } from "../store";
import { makeBookmark, mockTauri, resetMockTauri, resetStore } from "./mockTauri";
import {
  cleanupMounts,
  click,
  createDragEvent,
  mount,
  mustQuery,
  pressKey,
  settle,
} from "./testUtils";

describe("BookmarkList", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
  });

  it("renders bookmark title, domain, monogram fallback, and favicon fallback on image error", () => {
    setState((d) => {
      d.totalCount = 2;
      d.bookmarks = [
        makeBookmark({
          id: 1,
          title: "Solid Docs",
          url: "https://docs.solidjs.com",
          domain: "docs.solidjs.com",
        }),
        makeBookmark({
          id: 2,
          title: "With Icon",
          url: "https://icon.example",
          domain: "icon.example",
          iconUri: "https://icon.example/favicon.ico",
        }),
      ];
    });
    flush();

    const container = mount(() => <BookmarkList />);
    expect(container.textContent).toContain("Solid Docs");
    expect(container.textContent).toContain("docs.solidjs.com");
    expect(mustQuery(container, ".bm-monogram").textContent).toBe("D");

    setState((d) => {
      d.bookmarks = [
        makeBookmark({
          id: 1,
          title: "Folder Item",
          domain: "example.com",
          folderPath: "Engineering",
          dateAdded: 1_700_000_000_000_000,
        }),
      ];
      d.filter.collection = { type: "folder", value: 1 };
    });
    flush();
    expect(mustQuery(container, ".bm-subline").textContent).toBe("example.com");
    expect(mustQuery(container, ".bm-date").textContent).toBeTruthy();

    setState((d) => {
      d.filter.collection = { type: "all" };
      d.bookmarks = [
        makeBookmark({
          id: 2,
          title: "With Icon",
          url: "https://icon.example",
          domain: "icon.example",
          iconUri: "https://icon.example/favicon.ico",
        }),
      ];
    });
    flush();

    const img = mustQuery<HTMLImageElement>(container, ".bm-favicon");
    expect(img.getAttribute("src")).toBe("https://icon.example/favicon.ico");
    img.dispatchEvent(new Event("error"));
    flush();
    expect(container.querySelector(".bm-favicon")).toBeNull();
    expect(container.querySelectorAll(".bm-monogram")).toHaveLength(2);
  });

  it("selects row and toggles inspector edit mode on click", () => {
    setState((d) => {
      d.totalCount = 2;
      d.bookmarks = [
        makeBookmark({ id: 1, title: "First" }),
        makeBookmark({ id: 2, title: "Second" }),
      ];
      d.selectedIndex = 0;
      d.inspectorMode = "closed";
    });
    flush();

    const container = mount(() => <BookmarkList />);
    const rows = container.querySelectorAll<HTMLElement>(".bm-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute("aria-selected")).toBe("true");
    expect(rows[1].getAttribute("aria-selected")).toBe("false");

    click(rows[1]);
    expect(state.selectedIndex).toBe(1);
    expect(state.inspectorMode).toBe("edit");
    expect(rows[1].classList.contains("selected")).toBe(true);
    expect(rows[1].getAttribute("aria-selected")).toBe("true");

    click(rows[1]);
    expect(state.inspectorMode).toBe("closed");
  });

  it("handles tag pill clicks, link count filter, quick Copy/Open, dblclick, Enter, and drag state", async () => {
    const bm = makeBookmark({
      id: 3,
      title: "Rich Row",
      url: "https://rich.example",
      domain: "rich.example",
      linkCount: 2,
      tags: ["rust"],
    });
    mockTauri.queryBookmarks.mockResolvedValue([bm]);
    setState((d) => {
      d.totalCount = 1;
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "closed";
    });
    flush();

    const container = mount(() => <BookmarkList />);
    const row = mustQuery<HTMLElement>(container, ".bm-row");

    click(mustQuery(container, ".tag-chip"));
    expect(state.filter.tags).toEqual(["rust"]);
    expect(state.inspectorMode).toBe("closed");

    click(mustQuery(container, ".bm-link-count"));
    await settle();
    expect(state.filter.relatedTo).toBe(3);
    expect(relatedToTitle()).toBe("Rich Row");

    click(mustQuery(container, 'button[title="Copy URL"]'));
    await settle();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("https://rich.example");
    expect(statusMessage()).toBe("Copied rich.example");

    click(mustQuery(container, 'button[title="Open link"]'));
    await settle();
    expect(mockTauri.openUrl).toHaveBeenCalledWith("https://rich.example");

    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await settle();
    expect(mockTauri.openUrl).toHaveBeenCalledTimes(2);

    pressKey(row, "Enter");
    await settle();
    expect(mockTauri.openUrl).toHaveBeenCalledTimes(3);

    row.dispatchEvent(createDragEvent("dragstart"));
    flush();
    expect(state.draggingBookmarkId).toBe(3);

    row.dispatchEvent(createDragEvent("dragend"));
    flush();
    expect(state.draggingBookmarkId).toBeNull();
  });

  it("shows empty states for empty library, filtered view, empty trash, and filtered trash", async () => {
    const container = mount(() => <BookmarkList />);
    expect(container.textContent).toContain("Import Bookmarks…");

    setState((d) => {
      d.totalCount = 5;
      d.filter.query = "nonexistent";
    });
    flush();
    expect(container.textContent).toContain("Clear filters");

    setState((d) => {
      d.filter.collection = { type: "trash" };
      d.filter.query = "";
      d.trashCount = 0;
    });
    flush();
    expect(container.textContent).toContain("Trash is empty");

    setState((d) => {
      d.trashCount = 2;
      d.filter.query = "missing";
    });
    flush();
    click(mustQuery(container, ".empty-state button"));
    await settle();
    expect(state.filter.collection).toEqual({ type: "trash" });
    expect(state.filter.query).toBe("");
  });

  it("renders restore and permanent delete actions in Trash view", async () => {
    const trashedBm = makeBookmark({ id: 7, title: "Trashed", deletedAt: 1_700_000_000_000_000 });
    setState((d) => {
      d.totalCount = 1;
      d.trashCount = 1;
      d.filter.collection = { type: "trash" };
      d.bookmarks = [trashedBm];
    });
    flush();

    const container = mount(() => <BookmarkList />);
    const restoreBtn = mustQuery<HTMLButtonElement>(container, 'button[title="Restore bookmark"]');
    const deleteBtn = mustQuery<HTMLButtonElement>(container, 'button[title="Delete permanently"]');

    mockTauri.queryBookmarks.mockResolvedValueOnce([trashedBm]);
    click(restoreBtn);
    await settle();
    expect(mockTauri.restoreBookmark).toHaveBeenCalledWith(7);

    click(deleteBtn);
    await settle();
    expect(mockTauri.permanentlyDeleteBookmark).toHaveBeenCalledWith(7);
  });

  it("handles restore, permanent delete, and copy failures plus empty-library import and filtered clear", async () => {
    const container = mount(() => <BookmarkList />);
    click(mustQuery(container, ".empty-state button"));
    await settle();
    expect(mockTauri.pickAndImportBookmarks).toHaveBeenCalledTimes(1);

    setState((d) => {
      d.totalCount = 3;
      d.filter.query = "abc";
    });
    flush();
    click(mustQuery(container, ".empty-state button"));
    await settle();
    expect(state.filter.query).toBe("");

    const activeBm = makeBookmark({ id: 1, title: "Active" });
    setState((d) => {
      d.filter.collection = { type: "all" };
      d.bookmarks = [activeBm];
    });
    flush();
    const list = mustQuery<HTMLElement>(container, ".bookmark-list");
    list.scrollTop = 120;
    list.dispatchEvent(new Event("scroll"));

    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error("denied"));
    click(mustQuery(container, 'button[title="Copy URL"]'));
    await settle();
    flush();
    expect(statusMessage()).toContain("Copy failed");
    expect(statusMessage()).toContain("denied");

    const trashedBm = makeBookmark({
      id: 8,
      title: "Fail Trash",
      deletedAt: 1_700_000_000_000_000,
    });
    setState((d) => {
      d.filter.collection = { type: "trash" };
      d.trashCount = 1;
      d.bookmarks = [trashedBm];
    });
    flush();

    mockTauri.restoreBookmark.mockRejectedValueOnce(new Error("restore err"));
    click(mustQuery(container, 'button[title="Restore bookmark"]'));
    await settle();
    flush();
    expect(statusMessage()).toContain("Restore failed");
    expect(statusMessage()).toContain("restore err");

    mockTauri.permanentlyDeleteBookmark.mockRejectedValueOnce(new Error("perm err"));
    click(mustQuery(container, 'button[title="Delete permanently"]'));
    await settle();
    flush();
    expect(mockTauri.permanentlyDeleteBookmark).toHaveBeenCalledWith(8);
    expect(statusMessage()).toContain("Delete failed");
    expect(statusMessage()).toContain("perm err");
  });
});
