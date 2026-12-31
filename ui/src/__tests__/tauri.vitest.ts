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

    const filter = {
      collection: { type: "all" as const },
      query: "rs",
      tags: ["rust"],
      domain: null,
      relatedTo: null,
    };
    const createInput = {
      title: "A",
      url: "https://a.example",
      folderId: null,
      notes: "",
      iconUri: null,
      thumbnailUri: null,
      tags: [],
    };
    const updateInput = {
      title: "B",
      url: "https://b.example",
      folderId: 2,
      notes: "n",
    };
    const settings = {
      theme: "system" as const,
      keepRunningInTray: true,
      hideDockWhenClosed: false,
      trayClickOpensMenu: true,
      autoLockMinutes: 15,
      lockOnSleep: true,
      strictVaultFormat: false,
    };

    const cases: Array<[() => Promise<unknown>, string, Record<string, unknown> | undefined]> = [
      [() => tauri.getOverview(), "get_overview", undefined],
      [() => tauri.queryBookmarks(filter), "query_bookmarks", { filter }],
      [() => tauri.getBookmarkThumbnail(5), "get_bookmark_thumbnail", { bookmarkId: 5 }],
      [() => tauri.createFolder(null, "Work"), "create_folder", { parentId: null, name: "Work" }],
      [() => tauri.renameFolder(1, "Renamed"), "rename_folder", { folderId: 1, name: "Renamed" }],
      [() => tauri.moveFolder(1, 2), "move_folder", { folderId: 1, newParentId: 2 }],
      [() => tauri.deleteFolder(1, true), "delete_folder", { folderId: 1, deleteBookmarks: true }],
      [
        () => tauri.moveBookmarkToFolder(9, 2),
        "move_bookmark_to_folder",
        { bookmarkId: 9, folderId: 2 },
      ],
      [() => tauri.createBookmark(createInput), "create_bookmark", { input: createInput }],
      [
        () => tauri.updateBookmark(9, updateInput),
        "update_bookmark",
        { bookmarkId: 9, input: updateInput },
      ],
      [() => tauri.deleteBookmark(9), "delete_bookmark", { bookmarkId: 9 }],
      [() => tauri.restoreBookmark(9), "restore_bookmark", { bookmarkId: 9 }],
      [() => tauri.permanentlyDeleteBookmark(9), "permanently_delete_bookmark", { bookmarkId: 9 }],
      [() => tauri.emptyTrash(), "empty_trash", undefined],
      [() => tauri.addTag(9, "dev"), "add_tag", { bookmarkId: 9, tag: "dev" }],
      [() => tauri.removeTag(9, "dev"), "remove_tag", { bookmarkId: 9, tag: "dev" }],
      [() => tauri.getBookmarkLinks(9), "get_bookmark_links", { bookmarkId: 9 }],
      [
        () => tauri.suggestBookmarkLinks(9, 4),
        "suggest_bookmark_links",
        { bookmarkId: 9, limit: 4 },
      ],
      [
        () => tauri.getBookmarkNeighborhood(9, 2, 20),
        "get_bookmark_neighborhood",
        { bookmarkId: 9, depth: 2, maxNodes: 20 },
      ],
      [
        () => tauri.addBookmarkLink(9, 10),
        "add_bookmark_link",
        { bookmarkId: 9, targetBookmarkId: 10 },
      ],
      [
        () => tauri.removeBookmarkLink(9, 10),
        "remove_bookmark_link",
        { bookmarkId: 9, targetBookmarkId: 10 },
      ],
      [
        () => tauri.searchLinkableBookmarks(9, "q", 8),
        "search_linkable_bookmarks",
        { bookmarkId: 9, query: "q", limit: 8 },
      ],
      [
        () => tauri.searchNoteLinkBookmarks(null, "q", 6),
        "search_note_link_bookmarks",
        { bookmarkId: null, query: "q", limit: 6 },
      ],
      [() => tauri.getBookmarkLinkStatuses([1, 2]), "get_bookmark_link_statuses", { ids: [1, 2] }],
      [() => tauri.openUrl("https://a.example"), "open_url", { url: "https://a.example" }],
      [
        () => tauri.fetchIconForUrl("https://a.example"),
        "fetch_icon_for_url",
        { url: "https://a.example" },
      ],
      [() => tauri.pickIconFile(), "pick_icon_file", undefined],
      [
        () => tauri.fetchCoverForUrl("https://a.example"),
        "fetch_cover_for_url",
        { url: "https://a.example" },
      ],
      [
        () => tauri.fetchMetadataForUrl("https://a.example"),
        "fetch_metadata_for_url",
        { url: "https://a.example" },
      ],
      [
        () => tauri.fetchDescriptionForUrl("https://a.example"),
        "fetch_description_for_url",
        { url: "https://a.example" },
      ],
      [() => tauri.pickAndImportBookmarks(), "pick_and_import_bookmarks", undefined],
      [
        () => tauri.importBookmarksContent("<DL></DL>", "b.html"),
        "import_bookmarks_content",
        { content: "<DL></DL>", filename: "b.html" },
      ],
      [() => tauri.pickAndExportNetscapeHtml(), "pick_and_export_netscape_html", undefined],
      [() => tauri.getDbInfo(), "get_db_info", undefined],
      [
        () => tauri.openDatabasePath("/tmp/a.evermark"),
        "open_database_path",
        { path: "/tmp/a.evermark" },
      ],
      [() => tauri.pickAndOpenDatabase(), "pick_and_open_database", undefined],
      [() => tauri.pickAndCreateDatabase(), "pick_and_create_database", undefined],
      [() => tauri.lockDatabase(), "lock_database", undefined],
      [
        () => tauri.unlockDatabase("pw"),
        "unlock_database",
        { passphrase: "pw", keyfilePath: null },
      ],
      [() => tauri.setAutoLockMinutes(15), "set_auto_lock_minutes", { minutes: 15 }],
      [() => tauri.recordActivity(), "record_activity", undefined],
      [
        () => tauri.encryptDatabase("pw"),
        "encrypt_database",
        { passphrase: "pw", keyfilePath: null },
      ],
      [
        () => tauri.changePassphrase("old", "new"),
        "change_passphrase",
        {
          currentPassphrase: "old",
          newPassphrase: "new",
          currentKeyfilePath: null,
          newKeyfilePath: null,
        },
      ],
      [
        () => tauri.decryptDatabase("pw"),
        "decrypt_database",
        { passphrase: "pw", keyfilePath: null },
      ],
      [() => tauri.pickKeyfile(), "pick_keyfile", undefined],
      [() => tauri.generateKeyfile(), "generate_keyfile", undefined],
      [() => tauri.compactDatabase(), "compact_database", undefined],
      [() => tauri.getBridgeInfo(), "get_bridge_info", undefined],
      [() => tauri.getSettings(), "get_settings", undefined],
      [() => tauri.updateSettings(settings), "update_settings", { settings }],
    ];

    expect(cases.length).toBe(Object.keys(tauri).length);

    for (const [call, expectedCmd, expectedArgs] of cases) {
      mockInvoke.mockClear();
      await call();
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(mockInvoke).toHaveBeenCalledWith(expectedCmd, expectedArgs);
    }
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
