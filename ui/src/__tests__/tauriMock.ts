import { vi } from "vitest";
import type { FlushStatusEvent, VaultLockedEvent } from "../tauri";
import type {
  AppSettings,
  BookmarkLinkState,
  BookmarkNeighborhoodGraph,
  BookmarkRow,
  DbInfo,
  ExportStats,
  FolderRow,
  ImportStats,
  LinkedBookmarkRow,
  OverviewData,
  PageMetadata,
  SuggestedLinkRow,
} from "../types";

export function makeFolder(overrides: Partial<FolderRow> = {}): FolderRow {
  return {
    id: 1,
    parentId: null,
    name: "Work",
    position: 0,
    bookmarkCount: 1,
    ...overrides,
  };
}

export function makeBookmark(overrides: Partial<BookmarkRow> = {}): BookmarkRow {
  return {
    id: 1,
    folderId: null,
    folderPath: "",
    title: "Example Bookmark",
    url: "https://example.com",
    domain: "example.com",
    notes: "",
    iconId: null,
    iconUri: null,
    hasThumbnail: false,
    dateAdded: 1_700_000_000_000_000,
    lastModified: 1_700_000_000_000_000,
    deletedAt: null,
    linkCount: 0,
    tags: [],
    ...overrides,
  };
}

export function makeDbInfo(overrides: Partial<DbInfo> = {}): DbInfo {
  return {
    path: "/tmp/test.evermark",
    name: "test.evermark",
    opened: true,
    encrypted: false,
    locked: false,
    ...overrides,
  };
}

export function makeOverview(overrides: Partial<OverviewData> = {}): OverviewData {
  return {
    totalCount: 0,
    unfiledCount: 0,
    untaggedCount: 0,
    trashCount: 0,
    folders: [],
    tags: [],
    ...overrides,
  };
}

export function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    theme: "system",
    autoLockMinutes: 15,
    lockOnSleep: true,
    strictVaultFormat: false,
    keepRunningInTray: true,
    hideDockWhenClosed: true,
    trayClickOpensMenu: true,
    ...overrides,
  };
}

export function makeGraph(
  overrides: Partial<BookmarkNeighborhoodGraph> = {},
): BookmarkNeighborhoodGraph {
  return {
    centerId: 1,
    nodes: [
      {
        id: 1,
        title: "Center",
        url: "https://center.example",
        domain: "center.example",
        iconId: null,
        iconUri: null,
        hop: 0,
        linkCount: 1,
        tags: [],
      },
      {
        id: 2,
        title: "Neighbor",
        url: "https://neighbor.example",
        domain: "neighbor.example",
        iconId: null,
        iconUri: null,
        hop: 1,
        linkCount: 1,
        tags: [],
      },
    ],
    edges: [{ source: 1, target: 2, isManual: true, inNote: false }],
    ...overrides,
  };
}

let bookmarksChangedListeners: Array<() => void> = [];
let vaultLockedListeners: Array<(event: VaultLockedEvent) => void> = [];
let vaultFlushStatusListeners: Array<(event: FlushStatusEvent) => void> = [];

export const mockTauri = {
  getOverview: vi.fn(async () => makeOverview()),
  queryBookmarks: vi.fn(async (_filter?: unknown): Promise<BookmarkRow[]> => []),
  getBookmarkThumbnail: vi.fn(async (_bookmarkId?: number): Promise<string | null> => null),
  createFolder: vi.fn(async (_parentId?: number | null, _name?: string) => 100),
  renameFolder: vi.fn(async (_folderId?: number, _name?: string) => undefined),
  moveFolder: vi.fn(async (_folderId?: number, _newParentId?: number | null) => undefined),
  deleteFolder: vi.fn(async (_folderId?: number, _deleteBookmarks?: boolean) => 0),
  moveBookmarkToFolder: vi.fn(async (_bookmarkId?: number, _folderId?: number | null) => undefined),
  createBookmark: vi.fn(async (_input?: unknown) => 101),
  updateBookmark: vi.fn(async (_bookmarkId?: number, _input?: unknown) => 0),
  deleteBookmark: vi.fn(async (_bookmarkId?: number) => undefined),
  restoreBookmark: vi.fn(async (_bookmarkId?: number) => undefined),
  permanentlyDeleteBookmark: vi.fn(async (_bookmarkId?: number) => undefined),
  emptyTrash: vi.fn(async () => 0),
  addTag: vi.fn(async (_bookmarkId?: number, _tag?: string) => undefined),
  removeTag: vi.fn(async (_bookmarkId?: number, _tag?: string) => undefined),
  getBookmarkLinks: vi.fn(async (_bookmarkId?: number): Promise<LinkedBookmarkRow[]> => []),
  suggestBookmarkLinks: vi.fn(
    async (_bookmarkId?: number, _limit?: number): Promise<SuggestedLinkRow[]> => [],
  ),
  getBookmarkNeighborhood: vi.fn(
    async (_bookmarkId?: number, _depth?: number, _maxNodes?: number) => makeGraph(),
  ),
  addBookmarkLink: vi.fn(async (_bookmarkId?: number, _targetBookmarkId?: number) => undefined),
  removeBookmarkLink: vi.fn(async (_bookmarkId?: number, _targetBookmarkId?: number) => undefined),
  searchLinkableBookmarks: vi.fn(async (): Promise<LinkedBookmarkRow[]> => []),
  searchNoteLinkBookmarks: vi.fn(async (): Promise<LinkedBookmarkRow[]> => []),
  getBookmarkLinkStatuses: vi.fn(async (): Promise<Record<string, BookmarkLinkState>> => ({})),
  openUrl: vi.fn(async (_url?: string) => undefined),
  fetchIconForUrl: vi.fn(async () => ""),
  pickIconFile: vi.fn(async (): Promise<string | null> => null),
  fetchCoverForUrl: vi.fn(async (): Promise<string | null> => null),
  fetchMetadataForUrl: vi.fn(
    async (): Promise<PageMetadata> => ({
      title: null,
      description: null,
      iconUri: null,
      coverUri: null,
    }),
  ),
  fetchDescriptionForUrl: vi.fn(async (): Promise<string | null> => null),
  pickAndImportBookmarks: vi.fn(async (): Promise<ImportStats | null> => null),
  importBookmarksContent: vi.fn(
    async (): Promise<ImportStats> => ({
      foldersInserted: 0,
      foldersUpdated: 0,
      bookmarksInserted: 0,
      bookmarksUpdated: 0,
      tagsLinked: 0,
      skippedSeparators: 0,
      skippedOther: 0,
    }),
  ),
  pickAndExportNetscapeHtml: vi.fn(async (): Promise<ExportStats | null> => null),
  getDbInfo: vi.fn(async () => makeDbInfo()),
  openDatabasePath: vi.fn(async (path: string) =>
    makeDbInfo({ path, name: path.split("/").pop() ?? path }),
  ),
  pickAndOpenDatabase: vi.fn(async (): Promise<DbInfo | null> => null),
  pickAndCreateDatabase: vi.fn(async (): Promise<DbInfo | null> => null),
  lockDatabase: vi.fn(async () => makeDbInfo({ encrypted: true, locked: true })),
  unlockDatabase: vi.fn(async () => makeDbInfo({ encrypted: true, locked: false })),
  setAutoLockMinutes: vi.fn(async () => undefined),
  recordActivity: vi.fn(async () => undefined),
  encryptDatabase: vi.fn(async () => makeDbInfo({ encrypted: true, locked: false })),
  changePassphrase: vi.fn(async () => makeDbInfo({ encrypted: true, locked: false })),
  decryptDatabase: vi.fn(async () => makeDbInfo({ encrypted: false, locked: false })),
  compactDatabase: vi.fn(async () => undefined),
  getBridgeInfo: vi.fn(async () => ({ port: 43210, token: "abcd1234efgh5678" })),
  getSettings: vi.fn(async (): Promise<AppSettings | null> => makeSettings()),
  updateSettings: vi.fn(async (settings: AppSettings) => settings),
};

export function createMockTauriModule() {
  return {
    tauri: mockTauri,
    listenBookmarksChanged: (handler: () => void) => {
      bookmarksChangedListeners.push(handler);
    },
    listenVaultLocked: (handler: (event: VaultLockedEvent) => void) => {
      vaultLockedListeners.push(handler);
    },
    listenVaultFlushStatus: (handler: (event: FlushStatusEvent) => void) => {
      vaultFlushStatusListeners.push(handler);
    },
  };
}

export function emitBookmarksChanged(): void {
  for (const fn of bookmarksChangedListeners) fn();
}

export function emitVaultLocked(event: VaultLockedEvent): void {
  for (const fn of vaultLockedListeners) fn(event);
}

export function emitVaultFlushStatus(event: FlushStatusEvent): void {
  for (const fn of vaultFlushStatusListeners) fn(event);
}

export function resetMockTauri(): void {
  bookmarksChangedListeners = [];
  vaultLockedListeners = [];
  vaultFlushStatusListeners = [];
  for (const fn of Object.values(mockTauri)) {
    fn.mockClear();
  }
  mockTauri.getOverview.mockImplementation(async () => makeOverview());
  mockTauri.queryBookmarks.mockImplementation(async () => []);
  mockTauri.getBookmarkThumbnail.mockImplementation(async () => null);
  mockTauri.createFolder.mockImplementation(async () => 100);
  mockTauri.renameFolder.mockImplementation(async () => undefined);
  mockTauri.moveFolder.mockImplementation(async () => undefined);
  mockTauri.deleteFolder.mockImplementation(async () => 0);
  mockTauri.moveBookmarkToFolder.mockImplementation(async () => undefined);
  mockTauri.createBookmark.mockImplementation(async () => 101);
  mockTauri.updateBookmark.mockImplementation(async () => 0);
  mockTauri.deleteBookmark.mockImplementation(async () => undefined);
  mockTauri.restoreBookmark.mockImplementation(async () => undefined);
  mockTauri.permanentlyDeleteBookmark.mockImplementation(async () => undefined);
  mockTauri.emptyTrash.mockImplementation(async () => 0);
  mockTauri.addTag.mockImplementation(async () => undefined);
  mockTauri.removeTag.mockImplementation(async () => undefined);
  mockTauri.getBookmarkLinks.mockImplementation(async () => []);
  mockTauri.suggestBookmarkLinks.mockImplementation(async () => []);
  mockTauri.getBookmarkNeighborhood.mockImplementation(async () => makeGraph());
  mockTauri.addBookmarkLink.mockImplementation(async () => undefined);
  mockTauri.removeBookmarkLink.mockImplementation(async () => undefined);
  mockTauri.searchLinkableBookmarks.mockImplementation(async () => []);
  mockTauri.searchNoteLinkBookmarks.mockImplementation(async () => []);
  mockTauri.getBookmarkLinkStatuses.mockImplementation(async () => ({}));
  mockTauri.openUrl.mockImplementation(async () => undefined);
  mockTauri.fetchIconForUrl.mockImplementation(async () => "");
  mockTauri.pickIconFile.mockImplementation(async () => null);
  mockTauri.fetchCoverForUrl.mockImplementation(async () => null);
  mockTauri.fetchMetadataForUrl.mockImplementation(async () => ({
    title: null,
    description: null,
    iconUri: null,
    coverUri: null,
  }));
  mockTauri.fetchDescriptionForUrl.mockImplementation(async () => null);
  mockTauri.pickAndImportBookmarks.mockImplementation(async () => null);
  mockTauri.pickAndExportNetscapeHtml.mockImplementation(async () => null);
  mockTauri.getDbInfo.mockImplementation(async () => makeDbInfo());
  mockTauri.openDatabasePath.mockImplementation(async (path: string) =>
    makeDbInfo({ path, name: path.split("/").pop() ?? path }),
  );
  mockTauri.pickAndOpenDatabase.mockImplementation(async () => null);
  mockTauri.pickAndCreateDatabase.mockImplementation(async () => null);
  mockTauri.lockDatabase.mockImplementation(async () =>
    makeDbInfo({ encrypted: true, locked: true }),
  );
  mockTauri.unlockDatabase.mockImplementation(async () =>
    makeDbInfo({ encrypted: true, locked: false }),
  );
  mockTauri.setAutoLockMinutes.mockImplementation(async () => undefined);
  mockTauri.recordActivity.mockImplementation(async () => undefined);
  mockTauri.encryptDatabase.mockImplementation(async () =>
    makeDbInfo({ encrypted: true, locked: false }),
  );
  mockTauri.changePassphrase.mockImplementation(async () =>
    makeDbInfo({ encrypted: true, locked: false }),
  );
  mockTauri.decryptDatabase.mockImplementation(async () =>
    makeDbInfo({ encrypted: false, locked: false }),
  );
  mockTauri.compactDatabase.mockImplementation(async () => undefined);
  mockTauri.getBridgeInfo.mockImplementation(async () => ({
    port: 43210,
    token: "abcd1234efgh5678",
  }));
  mockTauri.getSettings.mockImplementation(async () => makeSettings());
  mockTauri.updateSettings.mockImplementation(async (settings: AppSettings) => settings);
}
