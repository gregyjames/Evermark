import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Inspector } from "../components/Inspector";
import {
  notesModalOpen,
  openCreateMode,
  setState,
  state,
  statusMessage,
  thumbnailCache,
} from "../store";
import {
  makeBookmark,
  makeFolder,
  makeOverview,
  mockTauri,
  resetMockTauri,
  resetStore,
} from "./mockTauri";
import {
  cleanupMounts,
  click,
  mount,
  mustQuery,
  pressKey,
  setInputValue,
  setSelectValue,
  settle,
} from "./testUtils";

describe("Inspector", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
    vi.useRealTimers();
  });

  it("creates a bookmark, autofills metadata on URL blur, validates invalid URL, and selects the new bookmark", async () => {
    const created = makeBookmark({
      id: 202,
      title: "Vitest",
      url: "https://vitest.dev",
      domain: "vitest.dev",
      notes: "Fast test runner",
      iconUri: "https://vitest.dev/favicon.ico",
      hasThumbnail: true,
    });
    mockTauri.fetchMetadataForUrl.mockResolvedValueOnce({
      title: "Vitest",
      description: "Fast test runner",
      iconUri: "https://vitest.dev/favicon.ico",
      coverUri: "https://vitest.dev/cover.png",
    });
    mockTauri.createBookmark.mockResolvedValueOnce(202);
    mockTauri.getOverview.mockResolvedValueOnce(makeOverview({ totalCount: 2 }));
    mockTauri.queryBookmarks.mockResolvedValueOnce([
      makeBookmark({ id: 1, title: "Existing" }),
      created,
    ]);

    openCreateMode();
    setState((d) => {
      d.folders = [makeFolder({ id: 3, name: "Tools" })];
    });
    flush();

    const container = mount(() => <Inspector />);
    const urlInput = mustQuery<HTMLInputElement>(container, "#insp-url");
    const folderSelect = mustQuery<HTMLSelectElement>(container, "#insp-folder");
    const saveBtn = mustQuery<HTMLButtonElement>(container, "#btn-save-create");

    // Empty URL shows validation error from backend
    mockTauri.createBookmark
      .mockReset()
      .mockRejectedValueOnce(new Error("Enter a valid URL"))
      .mockResolvedValueOnce(202);
    click(saveBtn);
    await settle(4);
    expect(mustQuery(container, "#insp-url-error").classList.contains("hidden")).toBe(false);

    // Valid URL triggers metadata autofill on blur
    setInputValue(urlInput, "https://vitest.dev");
    urlInput.dispatchEvent(new Event("blur", { bubbles: true }));
    await settle(6);
    expect(mockTauri.fetchMetadataForUrl).toHaveBeenCalledWith("https://vitest.dev");
    expect(state.draft.title).toBe("Vitest");
    expect(state.draft.notes).toBe("Fast test runner");

    setSelectValue(folderSelect, "3");
    expect(state.draft.folderId).toBe(3);

    click(saveBtn);
    await settle(8);

    expect(mockTauri.createBookmark).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Vitest",
        url: "https://vitest.dev",
        folderId: 3,
      }),
    );
    expect(state.inspectorMode).toBe("edit");
    expect(state.selectedIndex).toBe(1);
    expect(state.bookmarks[state.selectedIndex]?.id).toBe(202);
  });

  it("cancels create mode via Cancel button", () => {
    openCreateMode();
    flush();

    const container = mount(() => <Inspector />);
    click(mustQuery(container, "#btn-cancel-create"));
    expect(state.inspectorMode).toBe("closed");
  });

  it("renders selected bookmark fields, saves edits, updates folder, Copy/Open, and closes", async () => {
    const bm = makeBookmark({
      id: 10,
      title: "Old Title",
      url: "https://old.example",
      domain: "old.example",
      notes: "Initial notes",
    });
    mockTauri.queryBookmarks.mockResolvedValue([bm]);
    setState((d) => {
      d.totalCount = 1;
      d.folders = [makeFolder({ id: 4, name: "Saved" })];
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    flush();

    const container = mount(() => <Inspector />);
    const titleInput = mustQuery<HTMLInputElement>(container, "#insp-title");
    expect(titleInput.value).toBe("Old Title");

    setInputValue(titleInput, "New Title");
    titleInput.dispatchEvent(new Event("blur", { bubbles: true }));
    await settle(6);

    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        title: "New Title",
        url: "https://old.example",
      }),
    );
    expect(state.bookmarks[0]?.title).toBe("New Title");

    setSelectValue(mustQuery<HTMLSelectElement>(container, "#insp-folder"), "4");
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ folderId: 4 }),
    );

    click(mustQuery(container, "#btn-copy"));
    await settle();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("https://old.example");

    click(mustQuery(container, "#btn-open"));
    await settle();
    expect(mockTauri.openUrl).toHaveBeenCalledWith("https://old.example");

    click(mustQuery(container, "#btn-close-inspector"));
    expect(state.inspectorMode).toBe("closed");
  });

  it("manages more menu, cover fetch/url/remove/error, icon popover actions, and description fetch", async () => {
    const bm = makeBookmark({
      id: 20,
      title: "Media",
      url: "https://media.example",
      domain: "media.example",
      hasThumbnail: true,
    });
    thumbnailCache.set(20, "https://media.example/cached.png");
    mockTauri.fetchCoverForUrl.mockResolvedValueOnce("https://media.example/new-cover.png");
    mockTauri.fetchIconForUrl.mockResolvedValueOnce("https://media.example/new-icon.ico");
    mockTauri.pickIconFile.mockResolvedValueOnce("data:image/png;base64,AAAA");
    mockTauri.fetchDescriptionForUrl.mockResolvedValueOnce("Fetched summary");

    setState((d) => {
      d.totalCount = 1;
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    flush();

    const container = mount(() => <Inspector />);
    await settle(4);

    // Cached cover displayed and overlay buttons work
    const coverImg = mustQuery<HTMLImageElement>(container, "#insp-cover-img");
    expect(coverImg.getAttribute("src")).toBe("https://media.example/cached.png");

    click(mustQuery(container, "#btn-cover-fetch"));
    await settle(6);
    expect(mockTauri.fetchCoverForUrl).toHaveBeenCalledWith("https://media.example");

    // Set cover URL popover
    click(mustQuery(container, "#btn-cover-url"));
    const coverUrlInput = mustQuery<HTMLInputElement>(container, "#cover-url-input");
    setInputValue(coverUrlInput, "javascript:alert(1)");
    click(mustQuery(container, "#btn-cover-apply"));
    await settle();
    expect(statusMessage()).toContain("http://");

    setInputValue(coverUrlInput, "https://media.example/manual.png");
    click(mustQuery(container, "#btn-cover-apply"));
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      20,
      expect.objectContaining({ thumbnailUri: "https://media.example/manual.png" }),
    );

    click(mustQuery(container, "#btn-cover-remove"));
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      20,
      expect.objectContaining({ thumbnailUri: null }),
    );

    // More menu opens and closes on outside mousedown
    const moreBtn = mustQuery(container, "#btn-inspector-more");
    click(moreBtn);
    expect(moreBtn.getAttribute("aria-expanded")).toBe("true");
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    flush();
    expect(moreBtn.getAttribute("aria-expanded")).toBe("false");

    // Fetch description from more menu
    click(moreBtn);
    const descItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".insp-more-item"),
    ).find((b) => b.textContent?.includes("Fetch description"));
    if (!descItem) throw new Error("Missing Fetch description menu item");
    click(descItem);
    await settle(6);
    expect(mockTauri.fetchDescriptionForUrl).toHaveBeenCalledWith("https://media.example");

    // Icon popover: apply URL, fetch, pick file, reset
    click(mustQuery(container, "#icon-swatch"));
    const iconUrlInput = mustQuery<HTMLInputElement>(container, "#icon-url-input");
    setInputValue(iconUrlInput, "https://media.example/icon.png");
    click(mustQuery(container, "#btn-icon-apply"));
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      20,
      expect.objectContaining({ iconUri: "https://media.example/icon.png" }),
    );

    click(mustQuery(container, "#icon-swatch"));
    click(mustQuery(container, "#btn-icon-fetch"));
    await settle(6);
    expect(mockTauri.fetchIconForUrl).toHaveBeenCalledWith("https://media.example");

    click(mustQuery(container, "#icon-swatch"));
    click(mustQuery(container, "#btn-icon-file"));
    await settle(6);
    expect(mockTauri.pickIconFile).toHaveBeenCalledTimes(1);

    click(mustQuery(container, "#icon-swatch"));
    click(mustQuery(container, "#btn-icon-reset"));
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      20,
      expect.objectContaining({ iconUri: null }),
    );
  });

  it("handles tags, suggestions, notes preview link actions, and related links/picker", async () => {
    vi.useFakeTimers();
    openCreateMode();
    setState((d) => {
      d.tags = [
        { id: 1, name: "frontend", bookmarkCount: 3 },
        { id: 2, name: "framework", bookmarkCount: 1 },
      ];
    });
    flush();

    const container = mount(() => <Inspector />);

    // Create-mode draft tags
    let tagInput = mustQuery<HTMLInputElement>(container, "#insp-tag-input");
    setInputValue(tagInput, "fr");
    tagInput.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    flush();
    const firstSugg = mustQuery<HTMLButtonElement>(container, "#tag-suggestions .tag-suggestion");
    firstSugg.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    flush();
    expect(state.draft.tags).toEqual(["frontend"]);

    click(mustQuery<HTMLButtonElement>(container, "#insp-tags .peek-tag"));
    expect(state.draft.tags).toEqual([]);

    // Edit-mode tags, notes, and linked bookmarks
    const bm = makeBookmark({
      id: 5,
      title: "Tagged",
      tags: ["rust"],
      notes: "Check [Other](evermark://bookmark/6)",
    });
    const other = makeBookmark({ id: 6, title: "Other" });
    mockTauri.getBookmarkLinks.mockResolvedValue([
      {
        id: 6,
        title: "Other",
        url: "https://other.example",
        domain: "other.example",
        iconId: null,
        iconUri: null,
        deletedAt: null,
        isManual: true,
        inNote: true,
        mentionedBy: true,
      },
    ]);
    mockTauri.suggestBookmarkLinks.mockResolvedValue([
      {
        id: 7,
        title: "Suggested",
        url: "https://sugg.example",
        domain: "sugg.example",
        iconId: null,
        iconUri: null,
        reason: "Shared tag",
        score: 0.9,
      },
    ]);
    mockTauri.searchLinkableBookmarks.mockResolvedValue([
      {
        id: 8,
        title: "Searched",
        url: "https://searched.example",
        domain: "searched.example",
        iconId: null,
        iconUri: null,
        deletedAt: null,
        isManual: false,
        inNote: false,
        mentionedBy: false,
      },
    ]);
    mockTauri.queryBookmarks.mockResolvedValue([bm, other]);
    mockTauri.getBookmarkLinkStatuses.mockResolvedValue({ "6": "active" });

    setState((d) => {
      d.bookmarks = [bm, other];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    flush();
    await settle(6);

    // Add & remove edit tag
    click(mustQuery(container, ".tag-add-chip"));
    tagInput = mustQuery<HTMLInputElement>(container, "#insp-tag-input");
    setInputValue(tagInput, "solid");
    pressKey(tagInput, "Enter");
    await settle(6);
    expect(mockTauri.addTag).toHaveBeenCalledWith(5, "solid");
    expect(state.bookmarks[0]?.tags).toEqual(["rust", "solid"]);

    const solidTagBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("#insp-tags .peek-tag"),
    ).find((b) => b.textContent?.includes("solid"));
    if (!solidTagBtn) throw new Error("Missing solid tag button");
    click(solidTagBtn);
    await settle(6);
    expect(mockTauri.removeTag).toHaveBeenCalledWith(5, "solid");

    // Expand notes modal
    click(mustQuery(container, "#btn-notes-expand"));
    expect(notesModalOpen()).toBe(true);

    // Related links & suggestions
    expect(container.textContent).toContain("Other");
    expect(container.textContent).toContain("In note");
    expect(container.textContent).toContain("Backlink");
    expect(container.textContent).toContain("Suggested");

    click(mustQuery(container, ".suggested-link-add"));
    await settle(6);
    expect(mockTauri.addBookmarkLink).toHaveBeenCalledWith(5, 7);

    click(mustQuery(container, ".linked-bookmark-remove"));
    await settle(6);
    expect(mockTauri.removeBookmarkLink).toHaveBeenCalledWith(5, 6);

    // Link picker search + Enter
    click(mustQuery(container, ".insp-section-action"));
    const linkInput = mustQuery<HTMLInputElement>(container, "#insp-link-input");
    linkInput.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    setInputValue(linkInput, "search");
    await vi.advanceTimersByTimeAsync(150);
    await settle(6);
    expect(mockTauri.searchLinkableBookmarks).toHaveBeenCalledWith(5, "search", 8);
    expect(container.querySelector("#link-suggestions")?.textContent).toContain("Searched");

    pressKey(linkInput, "Enter");
    await settle(6);
    expect(mockTauri.addBookmarkLink).toHaveBeenCalledWith(5, 8);
  });

  it("handles two-step delete for active bookmarks and restore / delete-forever for trashed bookmarks", async () => {
    setState((d) => {
      d.totalCount = 1;
      d.bookmarks = [makeBookmark({ id: 88, title: "Delete Me" })];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    flush();

    const container = mount(() => <Inspector />);
    const deleteBtn = mustQuery<HTMLButtonElement>(container, "#btn-delete");
    expect(deleteBtn.textContent?.trim()).toBe("Delete");

    click(deleteBtn);
    expect(mockTauri.deleteBookmark).not.toHaveBeenCalled();
    expect(deleteBtn.textContent?.trim()).toBe("Confirm delete");

    click(deleteBtn);
    await settle(6);
    expect(mockTauri.deleteBookmark).toHaveBeenCalledWith(88);

    // Trash view actions
    setState((d) => {
      d.bookmarks = [makeBookmark({ id: 90, title: "In Trash", deletedAt: 1_700_000_000_000_000 })];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    flush();

    click(mustQuery(container, "#btn-restore"));
    await settle(6);
    expect(mockTauri.restoreBookmark).toHaveBeenCalledWith(90);

    setState((d) => {
      d.bookmarks = [
        makeBookmark({ id: 91, title: "In Trash 2", deletedAt: 1_700_000_000_000_000 }),
      ];
      d.selectedIndex = 0;
    });
    flush();
    const foreverBtn = mustQuery<HTMLButtonElement>(container, "#btn-delete-forever");
    click(foreverBtn);
    expect(mockTauri.permanentlyDeleteBookmark).not.toHaveBeenCalled();
    click(foreverBtn);
    await settle(6);
    expect(mockTauri.permanentlyDeleteBookmark).toHaveBeenCalledWith(91);
  });

  it("handles notes preview link states (active/trashed/missing/external), cover/icon error fallbacks, and URL edit blur", async () => {
    const bm = makeBookmark({
      id: 30,
      title: "Preview Links",
      url: "https://preview.example",
      domain: "preview.example",
      iconUri: "https://preview.example/broken-icon.png",
      hasThumbnail: true,
      notes:
        "[Other](evermark://bookmark/31) [Trash](evermark://bookmark/32) [Gone](evermark://bookmark/33) [Docs](https://docs.example)",
    });
    const other = makeBookmark({ id: 31, title: "Target" });
    thumbnailCache.set(30, "https://preview.example/broken-cover.png");
    mockTauri.queryBookmarks.mockResolvedValue([bm, other]);
    mockTauri.getBookmarkLinkStatuses.mockResolvedValue({
      "31": "active",
      "32": "trashed",
      "33": "missing",
    });
    setState((d) => {
      d.totalCount = 2;
      d.bookmarks = [bm, other];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    flush();

    const container = mount(() => <Inspector />);
    await settle(6);

    // Cover and icon image error fallbacks
    mustQuery(container, "#insp-cover-img").dispatchEvent(new Event("error"));
    mustQuery(container, "#icon-swatch img").dispatchEvent(new Event("error"));
    flush();
    expect(container.querySelector("#insp-cover-img")).toBeNull();
    expect(container.querySelector("#icon-swatch img")).toBeNull();
    expect(container.querySelector("#icon-swatch-mono")).not.toBeNull();

    // Trashed link shows restore status without navigating
    click(mustQuery(container, '#insp-notes a[href="evermark://bookmark/32"]'));
    await settle();
    expect(state.selectedIndex).toBe(0);

    // Missing link removes dead link and saves patch
    click(mustQuery(container, '#insp-notes a[href="evermark://bookmark/33"]'));
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalled();

    // External link opens via openUrl
    click(mustQuery(container, '#insp-notes a[href="https://docs.example"]'));
    await settle();
    expect(mockTauri.openUrl).toHaveBeenCalledWith("https://docs.example");

    // Active internal link jumps to bookmark 31
    click(mustQuery(container, '#insp-notes a[href="evermark://bookmark/31"]'));
    await settle(6);
    expect(state.selectedIndex).toBe(1);

    // URL edit blur saves edit; backend error populates #insp-url-error
    const urlInput = mustQuery<HTMLInputElement>(container, "#insp-url");
    setInputValue(urlInput, "https://updated.example");
    urlInput.dispatchEvent(new Event("blur", { bubbles: true }));
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      31,
      expect.objectContaining({ url: "https://updated.example" }),
    );

    mockTauri.updateBookmark.mockRejectedValueOnce(new Error("Invalid URL"));
    setInputValue(urlInput, "not-a-url");
    urlInput.dispatchEvent(new Event("blur", { bubbles: true }));
    await settle(6);
    expect(mustQuery(container, "#insp-url-error").textContent).toContain("Invalid URL");

    // Keyboard Enter on notes preview opens notes modal
    const notesEl = mustQuery(container, "#insp-notes");
    pressKey(notesEl, "Enter");
    flush();
    expect(notesModalOpen()).toBe(true);
  });

  it("supports link picker keyboard navigation (ArrowDown, ArrowUp, Escape), click select, and error paths", async () => {
    vi.useFakeTimers();
    const bm = makeBookmark({ id: 40, title: "Hub" });
    mockTauri.queryBookmarks.mockResolvedValue([bm]);
    mockTauri.searchLinkableBookmarks.mockResolvedValue([
      {
        id: 41,
        title: "First Candidate",
        url: "https://first.example",
        domain: "first.example",
        iconId: null,
        iconUri: null,
        deletedAt: null,
        isManual: false,
        inNote: false,
        mentionedBy: false,
      },
      {
        id: 42,
        title: "Second Candidate",
        url: "https://second.example",
        domain: "second.example",
        iconId: null,
        iconUri: null,
        deletedAt: null,
        isManual: false,
        inNote: false,
        mentionedBy: false,
      },
    ]);
    setState((d) => {
      d.totalCount = 1;
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    flush();

    const container = mount(() => <Inspector />);
    await settle(6);

    click(mustQuery(container, ".insp-section-action"));
    const linkInput = mustQuery<HTMLInputElement>(container, "#insp-link-input");
    linkInput.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    setInputValue(linkInput, "cand");
    await vi.advanceTimersByTimeAsync(150);
    await settle(6);

    pressKey(linkInput, "ArrowDown");
    flush();
    let items = container.querySelectorAll(".link-suggestion");
    expect(items[1]?.classList.contains("active")).toBe(true);

    pressKey(linkInput, "ArrowUp");
    flush();
    items = container.querySelectorAll(".link-suggestion");
    expect(items[0]?.classList.contains("active")).toBe(true);

    // Click candidate with error path
    mockTauri.addBookmarkLink.mockRejectedValueOnce(new Error("link fail"));
    click(items[1] as HTMLElement);
    await settle(6);
    expect(statusMessage()).toContain("Link failed");

    // Escape closes link picker
    pressKey(linkInput, "Escape");
    flush();
    expect(container.querySelector("#insp-link-input")).toBeNull();

    // Tag Escape closes tag input
    click(mustQuery(container, ".tag-add-chip"));
    const tagInput = mustQuery<HTMLInputElement>(container, "#insp-tag-input");
    pressKey(tagInput, "Escape");
    flush();
    expect(container.querySelector("#insp-tag-input")).toBeNull();
    vi.useRealTimers();
  });
});
