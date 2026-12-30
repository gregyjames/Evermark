import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeStatusMessage,
  applyFlushStatus,
  applyLockedVault,
  appSettings,
  authMode,
  autoLockMinutes,
  clearFilters,
  clearRelatedToFilter,
  clearUiForLock,
  copySelectedUrl,
  cycleAutoLock,
  cycleTheme,
  dbInfo,
  expandedFolders,
  expandFolder,
  filterRelatedTo,
  flushErrorMessage,
  flushPendingInspectorEdits,
  importViaDialog,
  jumpToBookmark,
  loadSettings,
  lockVault,
  navBackStack,
  navForwardStack,
  navigateBack,
  navigateForward,
  onDatabaseSwitched,
  openUrl,
  patchSettings,
  recentDbs,
  refreshBookmarks,
  registerInspectorSaveHook,
  relatedToTitle,
  reloadAll,
  scheduleSearchRefresh,
  setCollectionFilter,
  setDbInfo,
  setState,
  setStatus,
  state,
  statusMessage,
  themeMode,
  toggleExpandedFolder,
  toggleTagFilter,
} from "../store";
import {
  makeBookmark,
  makeDbInfo,
  makeFolder,
  makeOverview,
  makeSettings,
  mockTauri,
  resetMockTauri,
  resetStore,
} from "./mockTauri";
import { settle } from "./testUtils";

describe("store", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    registerInspectorSaveHook(null);
    vi.useRealTimers();
  });

  it("flushes state.bookmarks immediately after refreshBookmarks and reloadAll resolve", async () => {
    const bm = makeBookmark({ id: 42, title: "Flushed" });
    mockTauri.queryBookmarks.mockResolvedValueOnce([bm]);

    await refreshBookmarks();
    expect(state.bookmarks).toHaveLength(1);
    expect(state.bookmarks[0]?.id).toBe(42);
    expect(state.selectedIndex).toBe(0);

    const bm2 = makeBookmark({ id: 99, title: "Reloaded" });
    mockTauri.getOverview.mockResolvedValueOnce(
      makeOverview({ totalCount: 1, folders: [makeFolder({ id: 7, name: "Docs" })] }),
    );
    mockTauri.queryBookmarks.mockResolvedValueOnce([bm2]);

    await reloadAll();
    expect(state.bookmarks).toHaveLength(1);
    expect(state.bookmarks[0]?.id).toBe(99);
    expect(expandedFolders().has(7)).toBe(true);
  });

  it("clamps selectedIndex when bookmarks become empty, shrink, or start negative", async () => {
    setState((d) => {
      d.selectedIndex = 5;
    });
    flush();

    mockTauri.queryBookmarks.mockResolvedValueOnce([
      makeBookmark({ id: 1 }),
      makeBookmark({ id: 2 }),
    ]);
    await refreshBookmarks();
    expect(state.selectedIndex).toBe(1);

    setState((d) => {
      d.selectedIndex = -3;
    });
    flush();
    mockTauri.queryBookmarks.mockResolvedValueOnce([makeBookmark({ id: 1 })]);
    await refreshBookmarks();
    expect(state.selectedIndex).toBe(0);

    mockTauri.queryBookmarks.mockResolvedValueOnce([]);
    await refreshBookmarks();
    expect(state.selectedIndex).toBe(-1);
  });

  it("reconciles discriminated collection filters without leaving stale keys", () => {
    setCollectionFilter({ type: "folder", value: 2 });
    flush();
    expect(state.filter.collection).toEqual({ type: "folder", value: 2 });

    setCollectionFilter({ type: "all" });
    flush();
    expect(state.filter.collection).toEqual({ type: "all" });
    expect("value" in state.filter.collection).toBe(false);

    setState((d) => {
      d.filter.collection = { type: "folder", value: 9 };
      d.filter.query = "solid";
      d.filter.tags = ["ui"];
      d.filter.domain = "example.com";
      d.filter.relatedTo = 5;
    });
    flush();

    clearFilters();
    flush();
    expect(state.filter).toEqual({
      collection: { type: "all" },
      query: "",
      tags: [],
      domain: null,
      relatedTo: null,
    });
    expect(mockTauri.queryBookmarks).toHaveBeenCalled();
  });

  it("toggles tag filters case-insensitively and triggers refresh", () => {
    toggleTagFilter("Rust");
    flush();
    expect(state.filter.tags).toEqual(["Rust"]);
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(1);

    toggleTagFilter("rust");
    flush();
    expect(state.filter.tags).toEqual([]);
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(2);
  });

  it("filters related bookmarks and clears relatedTo filter", async () => {
    const target = makeBookmark({ id: 12, title: "Graph Target", url: "https://target.dev" });
    mockTauri.queryBookmarks.mockResolvedValueOnce([makeBookmark({ id: 1 }), target]);

    await filterRelatedTo(target);
    flush();

    expect(relatedToTitle()).toBe("Graph Target");
    expect(state.filter.relatedTo).toBe(12);
    expect(state.selectedIndex).toBe(1);
    expect(state.inspectorMode).toBe("edit");

    clearRelatedToFilter();
    flush();
    expect(relatedToTitle()).toBeNull();
    expect(state.filter.relatedTo).toBeNull();
  });

  it("manages navigation history and clears filters when jumping to an unloaded bookmark", async () => {
    const a = makeBookmark({ id: 1, title: "A" });
    const b = makeBookmark({ id: 2, title: "B" });
    setState((d) => {
      d.bookmarks = [a];
      d.selectedIndex = 0;
      d.filter.query = "A";
    });
    flush();

    mockTauri.queryBookmarks.mockResolvedValueOnce([a, b]);
    const res = await jumpToBookmark(2);
    flush();

    expect(res).toBe("ok");
    expect(state.filter.query).toBe("");
    expect(state.selectedIndex).toBe(1);
    expect(navBackStack()).toEqual([1]);
    expect(navForwardStack()).toEqual([]);

    await navigateBack();
    flush();
    expect(state.selectedIndex).toBe(0);
    expect(navBackStack()).toEqual([]);
    expect(navForwardStack()).toEqual([2]);

    await navigateForward();
    flush();
    expect(state.selectedIndex).toBe(1);
    expect(navBackStack()).toEqual([1]);
    expect(navForwardStack()).toEqual([]);

    expect(await jumpToBookmark(999)).toBe("not_found");
    flush();
    expect(statusMessage()).toContain("not found");

    mockTauri.queryBookmarks.mockResolvedValueOnce([a, b]);
    expect(await jumpToBookmark(2)).toBe("ok");
  });

  it("aborts navigateBack when the inspector save hook returns false", async () => {
    const a = makeBookmark({ id: 1 });
    const b = makeBookmark({ id: 2 });
    setState((d) => {
      d.bookmarks = [a, b];
      d.selectedIndex = 1;
    });
    flush();
    mockTauri.queryBookmarks.mockResolvedValue([a, b]);
    await jumpToBookmark(1);
    registerInspectorSaveHook(async () => false);

    expect(await flushPendingInspectorEdits()).toBe(false);
    await navigateBack();
    flush();
    expect(state.selectedIndex).toBe(0);
  });

  it("ignores out-of-order refreshBookmarks responses", async () => {
    let resolveFirst!: (rows: ReturnType<typeof makeBookmark>[]) => void;
    let resolveSecond!: (rows: ReturnType<typeof makeBookmark>[]) => void;

    mockTauri.queryBookmarks
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSecond = r;
          }),
      );

    const p1 = refreshBookmarks();
    const p2 = refreshBookmarks();

    resolveSecond([makeBookmark({ id: 2, title: "Fresh" })]);
    await p2;
    resolveFirst([makeBookmark({ id: 1, title: "Stale" })]);
    await p1;

    expect(state.bookmarks).toHaveLength(1);
    expect(state.bookmarks[0]?.id).toBe(2);
  });

  it("debounces scheduleSearchRefresh and auto-clears status messages", async () => {
    vi.useFakeTimers();

    scheduleSearchRefresh("alpha");
    scheduleSearchRefresh("alpine");
    expect(mockTauri.queryBookmarks).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(110);
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(1);

    scheduleSearchRefresh("");
    await settle();
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(2);

    setStatus("Saved!");
    flush();
    expect(activeStatusMessage()).toBe("Saved!");
    await vi.advanceTimersByTimeAsync(4600);
    flush();
    expect(statusMessage()).toBeNull();
  });

  it("ignores stale vault flush status events and clears on recovery", () => {
    expect(applyFlushStatus(2, "disk full")).toBe(true);
    flush();
    expect(flushErrorMessage()).toBe("Failed to save encrypted vault: disk full");
    setStatus("temporary");
    flush();
    expect(activeStatusMessage()).toBe("Failed to save encrypted vault: disk full");

    expect(applyFlushStatus(1, "older error")).toBe(false);
    flush();
    expect(flushErrorMessage()).toBe("Failed to save encrypted vault: disk full");

    expect(applyFlushStatus(3, null)).toBe(true);
    flush();
    expect(flushErrorMessage()).toBeNull();
    expect(activeStatusMessage()).toBe("temporary");
  });

  it("loads, patches, rolls back, and cycles settings and theme/auto-lock", async () => {
    mockTauri.getSettings.mockResolvedValueOnce(
      makeSettings({ theme: "dark", autoLockMinutes: 30 }),
    );
    await loadSettings();
    flush();
    expect(appSettings().theme).toBe("dark");
    expect(themeMode()).toBe("dark");
    expect(autoLockMinutes()).toBe(30);
    expect(document.documentElement.dataset.theme).toBe("dark");

    mockTauri.getSettings.mockResolvedValueOnce(null);
    await loadSettings();
    await settle();
    expect(mockTauri.updateSettings).toHaveBeenCalled();

    mockTauri.updateSettings.mockRejectedValueOnce(new Error("boom"));
    await patchSettings({ theme: "light" });
    flush();
    expect(themeMode()).toBe("dark");
    expect(statusMessage()).toContain("Failed to save settings");

    mockTauri.updateSettings.mockImplementation(async (s) => s);
    cycleTheme();
    await settle();
    expect(themeMode()).toBe("light");

    cycleAutoLock();
    await settle();
    expect(autoLockMinutes()).toBe(60);
  });

  it("switches databases, handles locked vault, and toggles expanded folders", async () => {
    toggleExpandedFolder(1);
    flush();
    expect(expandedFolders().has(1)).toBe(true);
    expandFolder(1);
    toggleExpandedFolder(1);
    flush();
    expect(expandedFolders().has(1)).toBe(false);

    mockTauri.getOverview.mockResolvedValueOnce(makeOverview({ totalCount: 1 }));
    mockTauri.queryBookmarks.mockResolvedValueOnce([makeBookmark({ id: 3 })]);
    await onDatabaseSwitched(
      makeDbInfo({ name: "notes.evermark", path: "/dbs/notes.evermark" }),
      "Opened",
    );
    flush();
    expect(dbInfo()?.name).toBe("notes.evermark");
    expect(recentDbs()[0]?.path).toBe("/dbs/notes.evermark");
    expect(statusMessage()).toBe("Opened notes.evermark");

    await onDatabaseSwitched(
      makeDbInfo({
        name: "secret.evermark",
        path: "/dbs/secret.evermark",
        encrypted: true,
        locked: true,
      }),
      "Opened",
    );
    flush();
    expect(authMode()).toBe("unlock");
    expect(state.bookmarks).toEqual([]);

    setDbInfo(makeDbInfo({ encrypted: true, locked: false }));
    flush();
    await lockVault("Idle");
    flush();
    expect(mockTauri.lockDatabase).toHaveBeenCalledTimes(1);
    expect(authMode()).toBe("unlock");
  });

  it("handles importViaDialog, openUrl, and copySelectedUrl success and failure paths", async () => {
    mockTauri.pickAndImportBookmarks.mockResolvedValueOnce({
      foldersInserted: 1,
      foldersUpdated: 0,
      bookmarksInserted: 2,
      bookmarksUpdated: 3,
      tagsLinked: 4,
      skippedSeparators: 0,
      skippedOther: 0,
    });
    await importViaDialog();
    flush();
    expect(statusMessage()).toContain("Imported 2 new, 3 updated");

    mockTauri.pickAndImportBookmarks.mockRejectedValueOnce(new Error("bad file"));
    await importViaDialog();
    flush();
    expect(statusMessage()).toContain("Import failed");

    await openUrl("https://example.com");
    expect(mockTauri.openUrl).toHaveBeenCalledWith("https://example.com");

    mockTauri.openUrl.mockRejectedValueOnce(new Error("denied"));
    await openUrl("https://blocked.example");
    flush();
    expect(statusMessage()).toContain("Could not open URL");

    setState((d) => {
      d.bookmarks = [makeBookmark({ url: "https://copy.me", domain: "copy.me" })];
      d.selectedIndex = 0;
    });
    flush();
    await copySelectedUrl();
    flush();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("https://copy.me");
    expect(statusMessage()).toBe("Copied copy.me");

    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("no perms"));
    await copySelectedUrl();
    flush();
    expect(statusMessage()).toContain("Copy failed");
  });

  it("clears UI state and opens unlock dialog when vault locks", () => {
    setState((d) => {
      d.totalCount = 5;
      d.folders = [makeFolder()];
      d.bookmarks = [makeBookmark()];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
      d.dbSession = 1;
    });
    flush();

    clearUiForLock();
    flush();
    expect(state.bookmarks).toEqual([]);
    expect(state.folders).toEqual([]);
    expect(state.totalCount).toBe(0);
    expect(state.selectedIndex).toBe(-1);
    expect(state.inspectorMode).toBe("closed");
    expect(state.dbSession).toBe(2);

    applyLockedVault(makeDbInfo({ encrypted: true, locked: true }), "Timed out");
    flush();
    expect(authMode()).toBe("unlock");
  });
});
