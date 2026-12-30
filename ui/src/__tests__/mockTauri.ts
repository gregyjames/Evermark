import { flush } from "solid-js";
import {
  clearRecentDbs,
  clearThumbnailCache,
  setAppSettings,
  setAuthDescOverride,
  setAuthMode,
  setAutoLockMinutes,
  setDbInfo,
  setDbMenuOpen,
  setDropOverlayOpen,
  setExpandedFolders,
  setFlushErrorMessage,
  setGraphCenterId,
  setGraphModalOpen,
  setLinksRevision,
  setNavBackStack,
  setNavForwardStack,
  setNotesModalOpen,
  setRecentDbs,
  setRelatedToTitle,
  setScrollSelectedSeq,
  setSettingsModalOpen,
  setShortcutsModalOpen,
  setState,
  setStatusMessage,
  setThemeMode,
  setWelcomeError,
  setWelcomeOpen,
} from "../store";
import { makeDbInfo, makeSettings } from "./tauriMock";

export {
  createMockTauriModule,
  emitBookmarksChanged,
  emitVaultFlushStatus,
  emitVaultLocked,
  makeBookmark,
  makeDbInfo,
  makeFolder,
  makeGraph,
  makeOverview,
  makeSettings,
  mockTauri,
  resetMockTauri,
} from "./tauriMock";

export function resetStore(): void {
  localStorage.clear();
  clearThumbnailCache();
  clearRecentDbs();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.platform;
  setExpandedFolders(new Set<number>());
  setDbInfo(makeDbInfo());
  setWelcomeOpen(false);
  setWelcomeError("");
  setRecentDbs([]);
  setAuthMode(null);
  setAuthDescOverride(null);
  setDbMenuOpen(false);
  setNotesModalOpen(false);
  setLinksRevision(0);
  setRelatedToTitle(null);
  setGraphModalOpen(false);
  setGraphCenterId(null);
  setShortcutsModalOpen(false);
  setSettingsModalOpen(false);
  setAutoLockMinutes(15);
  setThemeMode("system");
  setAppSettings(makeSettings());
  setStatusMessage(null);
  setFlushErrorMessage(null);
  setDropOverlayOpen(false);
  setNavBackStack([]);
  setNavForwardStack([]);
  setScrollSelectedSeq(0);
  setState((d) => {
    d.totalCount = 0;
    d.unfiledCount = 0;
    d.untaggedCount = 0;
    d.trashCount = 0;
    d.folders = [];
    d.tags = [];
    d.bookmarks = [];
    d.dbGeneration = 0;
    d.dbSession = 0;
    d.filter = {
      collection: { type: "all" },
      query: "",
      tags: [],
      domain: null,
      relatedTo: null,
    };
    d.selectedIndex = 0;
    d.inspectorMode = "closed";
    d.iconPopoverOpen = false;
    d.coverPopoverOpen = false;
    d.confirmingDeleteId = null;
    d.creatingFolder = false;
    d.renamingFolderId = null;
    d.deletingFolderId = null;
    d.movingFolderId = null;
    d.draggingFolderId = null;
    d.draggingBookmarkId = null;
    d.draft = {
      title: "",
      url: "",
      folderId: null,
      notes: "",
      iconUri: null,
      thumbnailUri: null,
      tags: [],
    };
  });
  flush();
}
