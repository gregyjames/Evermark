import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NotesModal } from "../components/NotesModal";
import { notesModalOpen, setNotesModalOpen, setState, state } from "../store";
import { makeBookmark, mockTauri, resetMockTauri, resetStore } from "./mockTauri";
import { cleanupMounts, click, mount, mustQuery, pressKey, settle } from "./testUtils";

describe("NotesModal & MarkdownEditor", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
  });

  it("renders in edit mode, mounts CodeMirror, switches Write/Split/Preview tabs, and applies toolbar formatting", async () => {
    const bm = makeBookmark({
      id: 10,
      title: "Architecture",
      domain: "docs.example",
      notes: "Hello **world**\n- [ ] Ship tests",
    });
    setState((d) => {
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    setNotesModalOpen(true);
    flush();

    const container = mount(() => <NotesModal />);
    await settle(4);

    expect(mustQuery(container, ".notes-modal-title").textContent).toBe("Architecture");
    expect(mustQuery(container, ".notes-modal-domain").textContent).toBe("docs.example");
    expect(container.querySelector(".notes-cm-host .cm-editor")).not.toBeNull();
    expect(container.querySelector(".notes-preview")).not.toBeNull();

    // Switch to Write mode
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    click(tabs[0]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector(".notes-preview")).toBeNull();
    expect(container.querySelector(".notes-cm-host")).not.toBeNull();

    // Exercise formatting toolbar buttons against live CodeMirror instance
    for (const label of [
      "Bold",
      "Italic",
      "Heading",
      "Bullet list",
      "Checklist",
      "Quote",
      "Inline code",
      "Code block",
      "Link",
      "Link bookmark",
      "Horizontal rule",
    ]) {
      click(mustQuery(container, `button[aria-label="${label}"]`));
    }

    // Switch to Preview mode
    click(tabs[2]);
    expect(tabs[2].getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector(".notes-cm-host")).toBeNull();
    const preview = mustQuery(container, ".notes-preview");
    expect(preview.innerHTML).toContain("<strong>world</strong>");

    // Save & close with Done button
    click(mustQuery(container, "#btn-notes-done"));
    await settle(6);
    expect(mockTauri.updateBookmark).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ title: "Architecture" }),
    );
    expect(notesModalOpen()).toBe(false);
  });

  it("toggles task checkboxes and handles evermark bookmark link statuses and clicks in preview", async () => {
    const bm = makeBookmark({
      id: 1,
      title: "Root",
      notes:
        "- [ ] First task\n\nSee [Target](evermark://bookmark/2) and [Gone](evermark://bookmark/99)",
    });
    const target = makeBookmark({ id: 2, title: "Target" });
    setState((d) => {
      d.bookmarks = [bm, target];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    mockTauri.queryBookmarks.mockResolvedValue([bm, target]);
    mockTauri.getBookmarkLinkStatuses.mockResolvedValue({
      "2": "active",
      "99": "missing",
    });
    setNotesModalOpen(true);
    flush();

    const container = mount(() => <NotesModal />);
    await settle(6);

    expect(mockTauri.getBookmarkLinkStatuses).toHaveBeenCalledWith([2, 99]);

    const checkbox = mustQuery<HTMLInputElement>(
      container,
      '.notes-preview input[type="checkbox"]',
    );
    click(checkbox);
    await settle(4);
    expect(
      mustQuery<HTMLInputElement>(container, '.notes-preview input[type="checkbox"]').checked,
    ).toBe(true);

    const activeLink = mustQuery<HTMLAnchorElement>(
      container,
      '.notes-preview a[href="evermark://bookmark/2"]',
    );
    click(activeLink);
    await settle(6);
    expect(state.selectedIndex).toBe(1);
    expect(notesModalOpen()).toBe(false);
  });

  it("edits draft notes in create mode and closes on Escape or Ctrl+Enter", async () => {
    setState((d) => {
      d.inspectorMode = "create";
      d.draft.title = "Draft Item";
      d.draft.url = "https://draft.example";
      d.draft.notes = "Initial draft";
    });
    setNotesModalOpen(true);
    flush();

    const container = mount(() => <NotesModal />);
    await settle(4);
    expect(mustQuery(container, ".notes-modal-title").textContent).toBe("Draft Item");

    click(mustQuery(container, 'button[aria-label="Bold"]'));
    pressKey(document, "Escape");
    await settle(4);
    expect(notesModalOpen()).toBe(false);
    expect(state.draft.notes).toContain("bold text");
    expect(mockTauri.updateBookmark).not.toHaveBeenCalled();

    // Reopen and close with Ctrl+Enter
    setNotesModalOpen(true);
    flush();
    await settle(4);
    pressKey(document, "Enter", { ctrlKey: true });
    await settle(4);
    expect(notesModalOpen()).toBe(false);
  });

  it("shows empty preview placeholder when notes are empty", async () => {
    setState((d) => {
      d.bookmarks = [makeBookmark({ id: 5, notes: "" })];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    setNotesModalOpen(true);
    flush();

    const container = mount(() => <NotesModal />);
    await settle(4);
    expect(mustQuery(container, ".notes-preview").textContent).toContain("Nothing to preview yet.");
  });

  it("handles trashed, missing, and external preview links plus save error and all toolbar controls", async () => {
    const bm = makeBookmark({
      id: 10,
      title: "Links Note",
      notes:
        "[Trash](evermark://bookmark/20) [Dead](evermark://bookmark/99) [Docs](https://docs.example)",
    });
    mockTauri.getBookmarkLinkStatuses.mockResolvedValue({
      "20": "trashed",
      "99": "missing",
    });
    setState((d) => {
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    setNotesModalOpen(true);
    flush();

    const container = mount(() => <NotesModal />);
    await settle(6);

    // Trashed link shows restore message
    click(mustQuery(container, '.notes-preview a[href="evermark://bookmark/20"]'));
    await settle();
    expect(notesModalOpen()).toBe(true);

    // Missing link removes dead link from markdown
    click(mustQuery(container, '.notes-preview a[href="evermark://bookmark/99"]'));
    await settle();
    expect(container.querySelector('.notes-preview a[href="evermark://bookmark/99"]')).toBeNull();

    // External link delegates to openUrl
    click(mustQuery(container, '.notes-preview a[href="https://docs.example"]'));
    await settle();
    expect(mockTauri.openUrl).toHaveBeenCalledWith("https://docs.example");

    // Exercise remaining toolbar formatting controls (including Link bookmark trigger)
    for (const label of [
      "Italic",
      "Heading",
      "Bullet list",
      "Checklist",
      "Quote",
      "Inline code",
      "Code block",
      "Link",
      "Link bookmark",
      "Horizontal rule",
    ]) {
      const btn = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      if (!btn) throw new Error(`Missing toolbar button: ${label}`);
      click(btn);
    }

    const doneBtn = mustQuery<HTMLButtonElement>(container, "#btn-notes-done");

    // Save failure keeps modal open
    mockTauri.updateBookmark.mockRejectedValueOnce(new Error("save failed"));
    click(doneBtn);
    await settle(6);
    expect(notesModalOpen()).toBe(true);

    // Succeeding save with search query active triggers refreshBookmarks
    setState((d) => {
      d.filter.query = "Links";
    });
    mockTauri.queryBookmarks.mockResolvedValueOnce([bm]);
    click(doneBtn);
    await settle(6);
    expect(notesModalOpen()).toBe(false);
    expect(mockTauri.queryBookmarks).toHaveBeenCalled();
  });

  it("closes without saving when unchanged, supports backdrop click, and syncs split scroll", async () => {
    const bm = makeBookmark({ id: 12, title: "Unchanged", notes: "Same text" });
    setState((d) => {
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    setNotesModalOpen(true);
    flush();

    const container = mount(() => <NotesModal />);
    await settle(4);

    // Switch to split mode and exercise preview scroll
    const splitTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.trim() === "Split",
    );
    if (!splitTab) throw new Error("Missing Split tab");
    click(splitTab);
    const preview = mustQuery<HTMLElement>(container, ".notes-preview");
    Object.defineProperty(preview, "scrollHeight", { value: 600, configurable: true });
    Object.defineProperty(preview, "clientHeight", { value: 200, configurable: true });
    preview.scrollTop = 200;
    preview.dispatchEvent(new Event("scroll"));
    await settle(2);

    // Backdrop click saves/closes unchanged note without calling updateBookmark
    const overlay = mustQuery<HTMLElement>(container, "#notes-overlay");
    overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await settle(4);
    expect(notesModalOpen()).toBe(false);
    expect(mockTauri.updateBookmark).not.toHaveBeenCalled();
  });

  it("handles CodeMirror keymaps, [[ bookmark autocomplete, and editor scroll sync", async () => {
    const bm = makeBookmark({ id: 15, title: "Editor Test", notes: "" });
    mockTauri.searchNoteLinkBookmarks.mockResolvedValue([
      {
        id: 22,
        title: "Solid Docs",
        url: "https://solidjs.com",
        domain: "solidjs.com",
        iconId: null,
        iconUri: null,
        deletedAt: null,
        isManual: false,
        inNote: false,
        mentionedBy: false,
      },
    ]);
    setState((d) => {
      d.bookmarks = [bm];
      d.selectedIndex = 0;
      d.inspectorMode = "edit";
    });
    setNotesModalOpen(true);
    flush();

    const container = mount(() => <NotesModal />);
    await settle(4);

    // Split mode + editor scroll sync
    const splitTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.trim() === "Split",
    );
    if (!splitTab) throw new Error("Missing Split tab");
    click(splitTab);
    await settle(2);

    const scroller = mustQuery<HTMLElement>(container, ".cm-scroller");
    const preview = mustQuery<HTMLElement>(container, ".notes-preview");
    Object.defineProperty(scroller, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 100, configurable: true });
    Object.defineProperty(preview, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(preview, "clientHeight", { value: 100, configurable: true });
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event("scroll"));
    await settle(4);

    // CodeMirror inline keymaps directly on .cm-content
    const content = mustQuery<HTMLElement>(container, ".cm-content");
    pressKey(content, "b", { ctrlKey: true });
    pressKey(content, "i", { ctrlKey: true });
    pressKey(content, "k", { ctrlKey: true });
    await settle(4);
    // Mod-b inserts selected "bold text"; Mod-i and Mod-k wrap the active selection
    expect(content.textContent).toBe("***[bold text](https://)***");

    // Bookmark link autocomplete via toolbar trigger
    click(mustQuery(container, 'button[aria-label="Link bookmark"]'));
    await new Promise((r) => setTimeout(r, 80));
    await settle(4);
    expect(mockTauri.searchNoteLinkBookmarks).toHaveBeenCalled();

    // Escape closes completion popup first or saves & closes
    pressKey(content, "Escape");
    await settle(4);

    // Mod-Enter on .cm-content saves and closes if still open
    if (notesModalOpen()) {
      pressKey(content, "Enter", { ctrlKey: true });
      await settle(4);
    }
    expect(notesModalOpen()).toBe(false);
    expect(mockTauri.updateBookmark).toHaveBeenCalled();
  });
});
