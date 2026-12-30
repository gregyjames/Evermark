import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke, mockListen, eventHandlers } = vi.hoisted(() => {
  const eventHandlers = new Map<string, (event: { payload?: unknown }) => void>();
  return {
    mockInvoke: vi.fn(async () => undefined),
    mockListen: vi.fn(async (eventName: string, cb: (event: { payload?: unknown }) => void) => {
      eventHandlers.set(eventName, cb);
      return () => {};
    }),
    eventHandlers,
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mockListen,
}));

describe("tauri IPC wrappers", () => {
  beforeEach(() => {
    mockInvoke.mockClear();
    mockListen.mockClear();
    eventHandlers.clear();
  });

  it("forwards all command invocations with the expected names and argument shapes", async () => {
    const actual = await vi.importActual<typeof import("../tauri")>("../tauri");
    const { tauri } = actual;

    await tauri.getOverview();
    await tauri.queryBookmarks({
      collection: { type: "all" },
      query: "rs",
      tags: ["rust"],
      domain: null,
      relatedTo: null,
    });
    await tauri.getBookmarkThumbnail(5);
    await tauri.createFolder(null, "Work");
    await tauri.renameFolder(1, "Renamed");
    await tauri.moveFolder(1, 2);
    await tauri.deleteFolder(1, true);
    await tauri.moveBookmarkToFolder(9, 2);
    await tauri.createBookmark({
      title: "A",
      url: "https://a.example",
      folderId: null,
      notes: "",
      iconUri: null,
      thumbnailUri: null,
      tags: [],
    });
    await tauri.updateBookmark(9, {
      title: "B",
      url: "https://b.example",
      folderId: 2,
      notes: "n",
    });
    await tauri.deleteBookmark(9);
    await tauri.restoreBookmark(9);
    await tauri.permanentlyDeleteBookmark(9);
    await tauri.emptyTrash();
    await tauri.addTag(9, "dev");
    await tauri.removeTag(9, "dev");
    await tauri.getBookmarkLinks(9);
    await tauri.suggestBookmarkLinks(9, 4);
    await tauri.getBookmarkNeighborhood(9, 2, 20);
    await tauri.addBookmarkLink(9, 10);
    await tauri.removeBookmarkLink(9, 10);
    await tauri.searchLinkableBookmarks(9, "q", 8);
    await tauri.searchNoteLinkBookmarks(null, "q", 6);
    await tauri.getBookmarkLinkStatuses([1, 2]);
    await tauri.openUrl("https://a.example");
    await tauri.fetchIconForUrl("https://a.example");
    await tauri.pickIconFile();
    await tauri.fetchCoverForUrl("https://a.example");
    await tauri.fetchMetadataForUrl("https://a.example");
    await tauri.fetchDescriptionForUrl("https://a.example");
    await tauri.pickAndImportBookmarks();
    await tauri.importBookmarksContent("<DL></DL>", "b.html");
    await tauri.pickAndExportNetscapeHtml();
    await tauri.getDbInfo();
    await tauri.openDatabasePath("/tmp/a.evermark");
    await tauri.pickAndOpenDatabase();
    await tauri.pickAndCreateDatabase();
    await tauri.lockDatabase();
    await tauri.unlockDatabase("pw");
    await tauri.setAutoLockMinutes(15);
    await tauri.recordActivity();
    await tauri.encryptDatabase("pw");
    await tauri.changePassphrase("old", "new");
    await tauri.decryptDatabase("pw");
    await tauri.compactDatabase();
    await tauri.getBridgeInfo();
    await tauri.getSettings();
    await tauri.updateSettings({
      theme: "system",
      keepRunningInTray: true,
      hideDockWhenClosed: false,
      trayClickOpensMenu: true,
      autoLockMinutes: 15,
      lockOnSleep: true,
    });

    expect(mockInvoke).toHaveBeenCalledTimes(48);
    expect(mockInvoke).toHaveBeenCalledWith("get_overview", undefined);
    expect(mockInvoke).toHaveBeenCalledWith("get_bookmark_neighborhood", {
      bookmarkId: 9,
      depth: 2,
      maxNodes: 20,
    });
    expect(mockInvoke).toHaveBeenCalledWith("change_passphrase", {
      currentPassphrase: "old",
      newPassphrase: "new",
    });
  });

  it("registers event listeners and forwards non-empty payloads", async () => {
    const { listenBookmarksChanged, listenVaultLocked, listenVaultFlushStatus } =
      await vi.importActual<typeof import("../tauri")>("../tauri");

    const onChanged = vi.fn();
    const onLocked = vi.fn();
    const onFlush = vi.fn();

    listenBookmarksChanged(onChanged);
    listenVaultLocked(onLocked);
    listenVaultFlushStatus(onFlush);
    await Promise.resolve();

    expect(mockListen).toHaveBeenCalledTimes(3);

    eventHandlers.get("bookmarks-changed")?.({});
    expect(onChanged).toHaveBeenCalledTimes(1);

    eventHandlers.get("vault-locked")?.({});
    expect(onLocked).not.toHaveBeenCalled();
    const lockPayload = { info: { opened: true }, reason: "idle" };
    eventHandlers.get("vault-locked")?.({ payload: lockPayload });
    expect(onLocked).toHaveBeenCalledWith(lockPayload);

    eventHandlers.get("vault-flush-status")?.({});
    expect(onFlush).not.toHaveBeenCalled();
    const flushPayload = { seq: 3, error: null, recovered: true };
    eventHandlers.get("vault-flush-status")?.({ payload: flushPayload });
    expect(onFlush).toHaveBeenCalledWith(flushPayload);
  });
});
