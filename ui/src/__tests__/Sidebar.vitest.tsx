import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Sidebar } from "../components/Sidebar";
import {
  authMode,
  dbMenuOpen,
  setDbInfo,
  setExpandedFolders,
  setState,
  settingsModalOpen,
  state,
  statusMessage,
  themeMode,
} from "../store";
import {
  makeDbInfo,
  makeFolder,
  makeOverview,
  mockTauri,
  resetMockTauri,
  resetStore,
} from "./mockTauri";
import {
  cleanupMounts,
  click,
  createDragEvent,
  mount,
  mustQuery,
  pressKey,
  setInputValue,
  setSelectValue,
  settle,
} from "./testUtils";

describe("Sidebar", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
  });

  it("renders collection counts and activates all collection filters", async () => {
    setState((d) => {
      d.totalCount = 12;
      d.unfiledCount = 3;
      d.untaggedCount = 4;
      d.trashCount = 2;
    });
    flush();

    const container = mount(() => <Sidebar />);
    const allBtn = mustQuery<HTMLButtonElement>(container, '[data-collection="all"]');
    const unfiledBtn = mustQuery<HTMLButtonElement>(container, '[data-collection="unfiled"]');
    const untaggedBtn = mustQuery<HTMLButtonElement>(container, '[data-collection="untagged"]');
    const recentBtn = mustQuery<HTMLButtonElement>(container, '[data-collection="recent"]');
    const trashBtn = mustQuery<HTMLButtonElement>(container, '[data-collection="trash"]');

    expect(allBtn.classList.contains("active")).toBe(true);
    expect(allBtn.textContent).toContain("12");
    expect(trashBtn.textContent).toContain("2");

    for (const [btn, type] of [
      [unfiledBtn, "unfiled"],
      [untaggedBtn, "untagged"],
      [recentBtn, "recent"],
      [trashBtn, "trash"],
    ] as const) {
      click(btn);
      await settle();
      expect(state.filter.collection).toEqual({ type });
      expect(btn.classList.contains("active")).toBe(true);
    }
    expect(allBtn.classList.contains("active")).toBe(false);
    expect(mockTauri.queryBookmarks).toHaveBeenCalledTimes(4);
  });

  it("renders nested folders, expands/collapses children, and activates selected folder", async () => {
    setState((d) => {
      d.folders = [
        makeFolder({ id: 1, parentId: null, name: "Work", bookmarkCount: 2 }),
        makeFolder({ id: 2, parentId: 1, name: "Docs", bookmarkCount: 5 }),
      ];
    });
    setExpandedFolders(new Set<number>());
    flush();

    const container = mount(() => <Sidebar />);
    expect(container.textContent).toContain("Work");
    expect(container.textContent).not.toContain("Docs");

    click(mustQuery<HTMLButtonElement>(container, "button.chev-btn"));
    expect(container.textContent).toContain("Docs");

    const docsRow = Array.from(container.querySelectorAll<HTMLElement>(".nav-row")).find((el) =>
      el.textContent?.includes("Docs"),
    );
    if (!docsRow) throw new Error("Missing Docs folder row");
    click(docsRow);
    await settle();
    expect(state.filter.collection).toEqual({ type: "folder", value: 2 });
    expect(docsRow.classList.contains("active")).toBe(true);

    click(mustQuery<HTMLButtonElement>(container, "button.chev-btn"));
    expect(container.textContent).not.toContain("Docs");
  });

  it("creates, renames, moves, and deletes folders (keep links and delete all)", async () => {
    const initialFolders = [
      makeFolder({ id: 1, parentId: null, name: "Work", bookmarkCount: 2 }),
      makeFolder({ id: 2, parentId: null, name: "Archive", bookmarkCount: 1 }),
    ];
    mockTauri.getOverview.mockResolvedValue(makeOverview({ folders: initialFolders }));
    setState((d) => {
      d.folders = initialFolders;
      d.filter.collection = { type: "folder", value: 1 };
    });
    flush();

    const container = mount(() => <Sidebar />);

    // Create inline folder
    click(mustQuery(container, "#btn-new-folder"));
    const createInput = mustQuery<HTMLInputElement>(container, ".folder-inline-input");
    setInputValue(createInput, "Reading");
    pressKey(createInput, "Enter");
    await settle(6);
    expect(mockTauri.createFolder).toHaveBeenCalledWith(null, "Reading");
    expect(state.creatingFolder).toBe(false);

    // Rename inline folder (cancel with Escape, then commit with Enter)
    click(mustQuery(container, 'button[aria-label="Rename Work"]'));
    let renameInput = mustQuery<HTMLInputElement>(container, ".folder-inline-input");
    pressKey(renameInput, "Escape");
    expect(state.renamingFolderId).toBeNull();

    click(mustQuery(container, 'button[aria-label="Rename Work"]'));
    renameInput = mustQuery<HTMLInputElement>(container, ".folder-inline-input");
    setInputValue(renameInput, "Projects");
    pressKey(renameInput, "Enter");
    await settle(6);
    expect(mockTauri.renameFolder).toHaveBeenCalledWith(1, "Projects");

    // Move folder into Archive
    click(mustQuery(container, 'button[aria-label="Move Work"]'));
    const moveSelect = mustQuery<HTMLSelectElement>(container, ".folder-move-bar select");
    setSelectValue(moveSelect, "2");
    click(mustQuery(container, ".folder-move-bar .folder-del-btn"));
    await settle(6);
    expect(mockTauri.moveFolder).toHaveBeenCalledWith(1, 2);

    // Delete folder keeping bookmarks
    click(mustQuery(container, 'button[aria-label="Delete Work"]'));
    const keepBtn = mustQuery(container, ".folder-delete-confirm .folder-del-btn:not(.danger)");
    click(keepBtn);
    await settle(6);
    expect(mockTauri.deleteFolder).toHaveBeenCalledWith(1, false);
    expect(state.filter.collection).toEqual({ type: "all" });

    // Delete folder and all bookmarks
    setState((d) => {
      d.folders = [makeFolder({ id: 2, parentId: null, name: "Archive", bookmarkCount: 1 })];
      d.filter.collection = { type: "folder", value: 2 };
    });
    flush();
    click(mustQuery(container, 'button[aria-label="Delete Archive"]'));
    click(mustQuery(container, ".folder-delete-confirm .folder-del-btn.danger"));
    await settle(6);
    expect(mockTauri.deleteFolder).toHaveBeenCalledWith(2, true);
  });

  it("handles drag-and-drop for bookmarks and folders", async () => {
    const folders = [
      makeFolder({ id: 1, parentId: null, name: "Work" }),
      makeFolder({ id: 2, parentId: null, name: "Personal" }),
    ];
    mockTauri.getOverview.mockResolvedValue(makeOverview({ folders }));
    setState((d) => {
      d.folders = folders;
    });
    flush();

    const container = mount(() => <Sidebar />);
    const unfiledBtn = mustQuery(container, '[data-collection="unfiled"]');
    const headerRow = mustQuery(container, ".section-header-row");

    // Drop bookmark onto Unfiled
    setState((d) => {
      d.draggingBookmarkId = 55;
    });
    flush();
    unfiledBtn.dispatchEvent(createDragEvent("dragover"));
    unfiledBtn.dispatchEvent(createDragEvent("drop"));
    await settle(6);
    expect(mockTauri.moveBookmarkToFolder).toHaveBeenCalledWith(55, null);

    // Drop bookmark onto folder (re-query live row after reloadAll)
    setState((d) => {
      d.draggingBookmarkId = 66;
    });
    flush();
    const bookmarkTargetRow = mustQuery<HTMLElement>(container, ".folder-row-wrap .nav-row");
    expect(bookmarkTargetRow.isConnected).toBe(true);
    bookmarkTargetRow.dispatchEvent(createDragEvent("drop"));
    await settle(6);
    expect(mockTauri.moveBookmarkToFolder).toHaveBeenCalledWith(66, 1);

    // Drop folder onto header (top level)
    setState((d) => {
      d.draggingFolderId = 2;
    });
    flush();
    headerRow.dispatchEvent(createDragEvent("drop"));
    await settle(6);
    expect(mockTauri.moveFolder).toHaveBeenCalledWith(2, null);

    // Drop folder onto another folder (re-query live row after reloadAll)
    setState((d) => {
      d.draggingFolderId = 2;
    });
    flush();
    const folderTargetRow = mustQuery<HTMLElement>(container, ".folder-row-wrap .nav-row");
    expect(folderTargetRow.isConnected).toBe(true);
    folderTargetRow.dispatchEvent(createDragEvent("drop"));
    await settle(6);
    expect(mockTauri.moveFolder).toHaveBeenCalledWith(2, 1);
  });

  it("opens DB switcher menu, runs actions, locks encrypted vault, and closes on Escape/outside click", async () => {
    setDbInfo(makeDbInfo({ encrypted: true, locked: false, name: "vault.evermark" }));
    flush();

    const container = mount(() => <Sidebar />);
    const trigger = mustQuery<HTMLButtonElement>(container, "#btn-db-trigger");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    click(trigger);
    expect(dbMenuOpen()).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    pressKey(document, "Escape");
    expect(dbMenuOpen()).toBe(false);

    click(trigger);
    click(mustQuery(container, "#btn-db-compact"));
    await settle(6);
    expect(mockTauri.compactDatabase).toHaveBeenCalledTimes(1);

    click(trigger);
    click(mustQuery(container, "#btn-db-export-html"));
    await settle(6);
    expect(mockTauri.pickAndExportNetscapeHtml).toHaveBeenCalledTimes(1);

    click(trigger);
    click(mustQuery(container, "#btn-db-open"));
    await settle(6);
    expect(mockTauri.pickAndOpenDatabase).toHaveBeenCalledTimes(1);

    click(trigger);
    click(mustQuery(container, "#btn-db-new"));
    await settle(6);
    expect(mockTauri.pickAndCreateDatabase).toHaveBeenCalledTimes(1);

    click(trigger);
    click(mustQuery(container, "#btn-db-lock"));
    await settle(6);
    expect(mockTauri.lockDatabase).toHaveBeenCalledTimes(1);
    expect(authMode()).toBe("unlock");

    click(trigger);
    document.body.click();
    flush();
    expect(dbMenuOpen()).toBe(false);
  });

  it("toggles tag filters, opens settings, and cycles theme from footer", async () => {
    setState((d) => {
      d.tags = [{ id: 1, name: "solid", bookmarkCount: 3 }];
    });
    flush();

    const container = mount(() => <Sidebar />);
    const pill = mustQuery<HTMLButtonElement>(container, ".sidebar-tag-pill");
    expect(pill.classList.contains("active")).toBe(false);

    click(pill);
    await settle();
    expect(state.filter.tags).toEqual(["solid"]);
    expect(pill.classList.contains("active")).toBe(true);

    click(pill);
    await settle();
    expect(state.filter.tags).toEqual([]);
    expect(pill.classList.contains("active")).toBe(false);

    click(mustQuery(container, "#btn-settings"));
    expect(settingsModalOpen()).toBe(true);

    click(mustQuery(container, "#btn-theme"));
    await settle();
    expect(themeMode()).toBe("dark");
  });

  it("handles folder CRUD errors, rename blur cancel, and DB compact/export errors", async () => {
    const initialFolders = [
      makeFolder({ id: 1, parentId: null, name: "Work", bookmarkCount: 2 }),
      makeFolder({ id: 2, parentId: null, name: "Archive", bookmarkCount: 1 }),
    ];
    mockTauri.getOverview.mockResolvedValue(makeOverview({ folders: initialFolders }));
    setDbInfo(makeDbInfo({ name: "err.evermark" }));
    setState((d) => {
      d.folders = initialFolders;
    });
    flush();

    const container = mount(() => <Sidebar />);

    // Rename blur cancels
    click(mustQuery(container, 'button[aria-label="Rename Work"]'));
    let renameInput = mustQuery<HTMLInputElement>(container, ".folder-inline-input");
    renameInput.dispatchEvent(new FocusEvent("blur"));
    flush();
    expect(state.renamingFolderId).toBeNull();

    // Rename error
    mockTauri.renameFolder.mockRejectedValueOnce(new Error("rename err"));
    click(mustQuery(container, 'button[aria-label="Rename Work"]'));
    renameInput = mustQuery<HTMLInputElement>(container, ".folder-inline-input");
    setInputValue(renameInput, "Fail");
    pressKey(renameInput, "Enter");
    await settle(6);
    flush();
    expect(statusMessage()).toContain("Rename failed");
    expect(statusMessage()).toContain("rename err");

    // Move error
    mockTauri.moveFolder.mockRejectedValueOnce(new Error("move err"));
    click(mustQuery(container, 'button[aria-label="Move Work"]'));
    const moveSelect = mustQuery<HTMLSelectElement>(container, ".folder-move-bar select");
    setSelectValue(moveSelect, "2");
    click(mustQuery(container, ".folder-move-bar .folder-del-btn"));
    await settle(6);
    flush();
    expect(statusMessage()).toContain("Move failed");
    expect(statusMessage()).toContain("move err");

    // Delete error
    mockTauri.deleteFolder.mockRejectedValueOnce(new Error("delete err"));
    click(mustQuery(container, 'button[aria-label="Delete Work"]'));
    click(mustQuery(container, ".folder-delete-confirm .folder-del-btn:not(.danger)"));
    await settle(6);
    flush();
    expect(statusMessage()).toContain("Delete failed");
    expect(statusMessage()).toContain("delete err");

    // Compact & export error paths in DB menu
    const trigger = mustQuery<HTMLButtonElement>(container, "#btn-db-trigger");
    mockTauri.compactDatabase.mockRejectedValueOnce(new Error("compact err"));
    click(trigger);
    click(mustQuery(container, "#btn-db-compact"));
    await settle(6);
    flush();
    expect(statusMessage()).toContain("Compact failed");
    expect(statusMessage()).toContain("compact err");

    mockTauri.pickAndExportNetscapeHtml.mockRejectedValueOnce(new Error("export err"));
    click(trigger);
    click(mustQuery(container, "#btn-db-export-html"));
    await settle(6);
    flush();
    expect(mockTauri.pickAndExportNetscapeHtml).toHaveBeenCalledTimes(1);
    expect(statusMessage()).toContain("Export failed");
    expect(statusMessage()).toContain("export err");
  });
});
