import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import {
  authMode,
  graphModalOpen,
  setState,
  settingsModalOpen,
  shortcutsModalOpen,
  state,
  welcomeOpen,
} from "../store";
import {
  emitBookmarksChanged,
  emitVaultFlushStatus,
  emitVaultLocked,
  makeBookmark,
  makeDbInfo,
  makeOverview,
  mockTauri,
  resetMockTauri,
  resetStore,
} from "./mockTauri";
import { cleanupMounts, createDragEvent, mount, mustQuery, pressKey, settle } from "./testUtils";

describe("App", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
  });

  it("shows WelcomeOverlay when database is unopened", async () => {
    mockTauri.getDbInfo.mockResolvedValueOnce(makeDbInfo({ opened: false, path: "", name: "" }));
    const container = mount(() => <App />);
    await settle(8);

    expect(welcomeOpen()).toBe(true);
    expect(container.querySelector("#welcome-overlay")).not.toBeNull();
  });

  it("shows AuthOverlay when database is locked", async () => {
    mockTauri.getDbInfo.mockResolvedValueOnce(
      makeDbInfo({ opened: true, encrypted: true, locked: true }),
    );
    const container = mount(() => <App />);
    await settle(8);

    expect(authMode()).toBe("unlock");
    expect(container.querySelector("#auth-overlay")).not.toBeNull();
  });

  it("loads overview and bookmarks on startup when unlocked", async () => {
    mockTauri.getDbInfo.mockResolvedValueOnce(makeDbInfo({ opened: true, locked: false }));
    mockTauri.getOverview.mockResolvedValueOnce(makeOverview({ totalCount: 1 }));
    mockTauri.queryBookmarks.mockResolvedValueOnce([
      makeBookmark({ id: 1, title: "Loaded Bookmark" }),
    ]);

    const container = mount(() => <App />);
    await settle(8);

    expect(state.bookmarks).toHaveLength(1);
    expect(container.textContent).toContain("Loaded Bookmark");
  });

  it("handles all keyboard shortcuts and ignores single-key shortcuts inside inputs", async () => {
    mockTauri.getDbInfo.mockResolvedValueOnce(makeDbInfo({ encrypted: true, locked: false }));
    mockTauri.getOverview.mockResolvedValue(makeOverview({ totalCount: 2 }));
    mockTauri.queryBookmarks.mockResolvedValue([
      makeBookmark({ id: 1, title: "One", url: "https://one.example", domain: "one.example" }),
      makeBookmark({ id: 2, title: "Two", url: "https://two.example", domain: "two.example" }),
    ]);

    const container = mount(() => <App />);
    await settle(8);

    pressKey(document, "ArrowDown");
    expect(state.selectedIndex).toBe(1);

    pressKey(document, "k");
    expect(state.selectedIndex).toBe(0);

    pressKey(document, "j");
    expect(state.selectedIndex).toBe(1);

    pressKey(document, "ArrowUp");
    expect(state.selectedIndex).toBe(0);

    pressKey(document, "e");
    expect(state.inspectorMode).toBe("edit");

    pressKey(document, " ");
    expect(state.inspectorMode).toBe("closed");

    pressKey(document, "Enter");
    await settle();
    expect(mockTauri.openUrl).toHaveBeenCalledWith("https://one.example");

    pressKey(document, "c", { ctrlKey: true });
    await settle();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("https://one.example");

    pressKey(document, "i", { metaKey: true });
    await settle();
    expect(mockTauri.pickAndImportBookmarks).toHaveBeenCalledTimes(1);

    pressKey(document, "k", { metaKey: true });
    expect(document.activeElement).toBe(mustQuery(container, "#search-input"));

    // Inside input, single-key shortcuts must not fire
    const searchInput = mustQuery<HTMLInputElement>(container, "#search-input");
    pressKey(searchInput, "j");
    pressKey(searchInput, "?");
    expect(state.selectedIndex).toBe(0);
    expect(shortcutsModalOpen()).toBe(false);

    // Escape blurs input first
    pressKey(searchInput, "Escape");
    expect(document.activeElement).not.toBe(searchInput);

    // Escape closes popovers before clearing filters
    setState((d) => {
      d.iconPopoverOpen = true;
      d.filter.domain = "example.com";
    });
    flush();
    pressKey(document, "Escape");
    expect(state.iconPopoverOpen).toBe(false);
    expect(state.filter.domain).toBe("example.com");

    pressKey(document, "Escape");
    expect(state.filter.domain).toBeNull();

    pressKey(document, "n", { metaKey: true });
    expect(state.inspectorMode).toBe("create");
    pressKey(document, "Escape");
    expect(state.inspectorMode).toBe("closed");

    pressKey(document, "g");
    expect(graphModalOpen()).toBe(true);
    pressKey(document, "Escape");
    expect(graphModalOpen()).toBe(false);

    pressKey(document, "?");
    expect(shortcutsModalOpen()).toBe(true);
    pressKey(document, "Escape");
    expect(shortcutsModalOpen()).toBe(false);

    pressKey(document, ",", { ctrlKey: true });
    expect(settingsModalOpen()).toBe(true);
    pressKey(document, "Escape");
    expect(settingsModalOpen()).toBe(false);

    pressKey(document, "l", { metaKey: true });
    await settle(6);
    expect(mockTauri.lockDatabase).toHaveBeenCalledTimes(1);
    expect(authMode()).toBe("unlock");
  });

  it("handles drag-and-drop file import overlay, success summary, and error", async () => {
    mockTauri.getDbInfo.mockResolvedValueOnce(makeDbInfo());
    mockTauri.importBookmarksContent.mockResolvedValueOnce({
      foldersInserted: 1,
      foldersUpdated: 0,
      bookmarksInserted: 2,
      bookmarksUpdated: 0,
      tagsLinked: 1,
      skippedSeparators: 0,
      skippedOther: 0,
    });

    const container = mount(() => <App />);
    await settle(8);

    window.dispatchEvent(createDragEvent("dragenter", { types: ["Files"] }));
    flush();
    expect(container.querySelector("#drop-overlay")).not.toBeNull();

    window.dispatchEvent(createDragEvent("dragleave", { types: ["Files"] }));
    flush();
    expect(container.querySelector("#drop-overlay")).toBeNull();

    const file = new File(["<DL></DL>"], "bookmarks.html", { type: "text/html" });
    Object.defineProperty(file, "text", { value: async () => "<DL></DL>" });
    window.dispatchEvent(createDragEvent("drop", { files: [file], types: ["Files"] }));
    await settle(8);

    expect(mockTauri.importBookmarksContent).toHaveBeenCalledWith("<DL></DL>", "bookmarks.html");
    expect(mustQuery(container, "#status-bar").textContent).toContain("Imported 2 new");

    mockTauri.importBookmarksContent.mockRejectedValueOnce(new Error("corrupt"));
    window.dispatchEvent(createDragEvent("drop", { files: [file], types: ["Files"] }));
    await settle(8);
    expect(mustQuery(container, "#status-bar").textContent).toContain("Import failed");
  });

  it("responds to bookmarks-changed, vault-flush-status, and vault-locked events", async () => {
    mockTauri.getDbInfo.mockResolvedValueOnce(makeDbInfo({ encrypted: true, locked: false }));
    mockTauri.getOverview.mockResolvedValue(makeOverview({ totalCount: 1 }));
    mockTauri.queryBookmarks.mockResolvedValue([makeBookmark({ id: 1, title: "Initial" })]);

    const container = mount(() => <App />);
    await settle(8);
    mockTauri.queryBookmarks.mockClear();

    emitBookmarksChanged();
    await settle(6);
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(1);

    emitVaultFlushStatus({ seq: 1, error: "io failed", recovered: false });
    flush();
    const statusBar = mustQuery<HTMLElement>(container, "#status-bar");
    expect(statusBar.textContent).toContain("io failed");
    expect(statusBar.classList.contains("hidden")).toBe(false);

    emitVaultFlushStatus({ seq: 2, error: null, recovered: true });
    flush();
    expect(statusBar.textContent).toContain("Encrypted vault saved.");

    emitVaultLocked({
      info: makeDbInfo({ encrypted: true, locked: true }),
      reason: "Sleep lock",
    });
    flush();
    expect(authMode()).toBe("unlock");
    expect(state.bookmarks).toEqual([]);
    expect(container.querySelector("#auth-overlay")).not.toBeNull();
  });
});
