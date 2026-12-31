import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthOverlay } from "../components/AuthOverlay";
import { NeighborhoodGraphModal } from "../components/NeighborhoodGraphModal";
import { SettingsModal } from "../components/SettingsModal";
import { WelcomeOverlay } from "../components/WelcomeOverlay";
import {
  authMode,
  graphCenterId,
  graphModalOpen,
  openGraphForBookmark,
  recentDbs,
  setAppSettings,
  setAuthMode,
  setDbInfo,
  setGraphModalOpen,
  setRecentDbs,
  setSettingsModalOpen,
  setState,
  settingsModalOpen,
  state,
  welcomeError,
} from "../store";
import {
  makeBookmark,
  makeDbInfo,
  makeGraph,
  makeSettings,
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
  settle,
} from "./testUtils";

describe("Modals and overlays", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
  });

  it("SettingsModal covers all 4 tabs, switches, encryption buttons, token toggle/copy, error, and close", async () => {
    setSettingsModalOpen(true);
    setDbInfo(makeDbInfo({ encrypted: false, locked: false }));
    setAppSettings(makeSettings({ keepRunningInTray: true, hideDockWhenClosed: true }));
    flush();

    const container = mount(() => <SettingsModal />);
    expect(mustQuery(container, "#settings-overlay")).not.toBeNull();

    // Appearance tab
    click(mustQuery(container, "#settings-theme-dark"));
    await settle(4);
    expect(mockTauri.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ theme: "dark" }),
    );

    // Menu Bar tab: disable keepRunningInTray -> disables hideDockWhenClosed
    click(mustQuery(container, "#settings-tab-tray"));
    click(mustQuery(container, "#settings-tray-toggle"));
    await settle(4);
    expect(mockTauri.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ trayClickOpensMenu: false }),
    );
    click(mustQuery(container, "#settings-tray-menu"));
    await settle(4);
    expect(mockTauri.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ trayClickOpensMenu: true }),
    );

    // Tab focus trap inside SettingsModal
    const modal = mustQuery<HTMLElement>(container, ".settings-modal");
    const focusables = Array.from(
      modal.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    focusables[focusables.length - 1].focus();
    pressKey(modal, "Tab");
    expect(document.activeElement).toBe(focusables[0]);
    pressKey(modal, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(focusables[focusables.length - 1]);

    click(mustQuery(container, "#settings-keep-in-tray"));
    await settle(4);
    expect(mockTauri.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ keepRunningInTray: false }),
    );
    expect(container.querySelector("#settings-hide-dock")).toBeNull();

    // Security tab: unencrypted shows Encrypt button (auto-lock hidden)
    click(mustQuery(container, "#settings-tab-security"));
    expect(container.querySelector("#settings-autolock-30")).toBeNull();
    click(mustQuery(container, "#btn-settings-encrypt"));
    expect(authMode()).toBe("encrypt");
    expect(settingsModalOpen()).toBe(false);

    // Reopen encrypted DB -> shows auto-lock, lock on sleep, Change passphrase & Decrypt
    setDbInfo(makeDbInfo({ encrypted: true, locked: false }));
    setSettingsModalOpen(true);
    flush();
    click(mustQuery(container, "#settings-tab-security"));
    click(mustQuery(container, "#settings-autolock-30"));
    await settle(4);
    expect(mockTauri.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ autoLockMinutes: 30 }),
    );

    click(mustQuery(container, "#settings-lock-on-sleep"));
    await settle(4);
    expect(mockTauri.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ lockOnSleep: false }),
    );

    click(mustQuery(container, "#btn-settings-change-pass"));
    expect(authMode()).toBe("change");

    setSettingsModalOpen(true);
    flush();
    click(mustQuery(container, "#settings-tab-security"));
    click(mustQuery(container, "#btn-settings-decrypt"));
    expect(authMode()).toBe("decrypt");

    // Extension tab: token mask, toggle reveal, copy, and error state
    setSettingsModalOpen(true);
    flush();
    click(mustQuery(container, "#settings-tab-extension"));
    await settle(6);
    expect(mockTauri.getBridgeInfo).toHaveBeenCalled();
    expect(container.textContent).toContain("43210");
    expect(container.textContent).not.toContain("abcd1234efgh5678");

    click(mustQuery(container, "#btn-settings-toggle-token"));
    expect(container.textContent).toContain("abcd1234efgh5678");

    click(mustQuery(container, "#btn-settings-copy-token"));
    await settle();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("abcd1234efgh5678");

    mockTauri.getBridgeInfo.mockRejectedValueOnce(new Error("bridge down"));
    click(mustQuery(container, "#settings-tab-appearance"));
    click(mustQuery(container, "#settings-tab-extension"));
    await settle(6);
    expect(container.textContent).toContain("bridge down");

    // Close via close button and backdrop click
    click(mustQuery(container, "#btn-settings-close"));
    expect(settingsModalOpen()).toBe(false);

    setSettingsModalOpen(true);
    flush();
    mustQuery(container, "#settings-overlay").dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true }),
    );
    flush();
    expect(settingsModalOpen()).toBe(false);
  });

  it("NeighborhoodGraphModal covers depth toggle, error state, isolated state, SVG hover, reset, and focus restore", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();

    openGraphForBookmark(1);
    flush();
    mockTauri.getBookmarkNeighborhood.mockResolvedValue(makeGraph({ centerId: 1 }));

    const container = mount(() => <NeighborhoodGraphModal />);
    await settle(6);
    expect(mockTauri.getBookmarkNeighborhood).toHaveBeenCalledWith(1, 2, 36);

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    click(tabs[0]);
    await settle(6);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(mockTauri.getBookmarkNeighborhood).toHaveBeenCalledWith(1, 1, 36);

    // SVG nodes & edges rendered
    const nodes = container.querySelectorAll(".graph-node");
    expect(nodes.length).toBe(2);
    expect(container.querySelectorAll(".graph-edge").length).toBe(1);

    // Error state
    mockTauri.getBookmarkNeighborhood.mockRejectedValueOnce(new Error("graph failed"));
    click(tabs[1]);
    await settle(6);
    expect(container.textContent).toContain("graph failed");

    // Isolated state (single node)
    mockTauri.getBookmarkNeighborhood.mockResolvedValueOnce(
      makeGraph({
        centerId: 1,
        nodes: [
          {
            id: 1,
            title: "Alone",
            url: "https://alone.example",
            domain: "alone.example",
            iconId: null,
            iconUri: null,
            hop: 0,
            linkCount: 0,
            tags: [],
          },
        ],
        edges: [],
      }),
    );
    click(tabs[0]);
    await settle(6);
    expect(container.textContent).toContain("No linked bookmarks yet");

    // Re-center and close restores focus
    click(mustQuery(container, "#btn-graph-close"));
    expect(graphModalOpen()).toBe(false);

    openGraphForBookmark(1);
    flush();
    setGraphModalOpen(false);
    flush();
    cleanupMounts();
    expect(graphCenterId()).toBe(1);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("NeighborhoodGraphModal covers hover, single-click re-center, double-click jump, Enter, Filter list, Tab trap, and backdrop", async () => {
    vi.useFakeTimers();
    mockTauri.getBookmarkNeighborhood.mockImplementation(async (centerId = 1) =>
      makeGraph({ centerId }),
    );
    mockTauri.queryBookmarks.mockResolvedValue([
      makeBookmark({ id: 1, title: "Alpha" }),
      makeBookmark({ id: 2, title: "Beta" }),
    ]);
    setState((d) => {
      d.bookmarks = [
        makeBookmark({ id: 1, title: "Alpha" }),
        makeBookmark({ id: 2, title: "Beta" }),
      ];
      d.selectedIndex = 0;
    });
    openGraphForBookmark(1);
    flush();

    const container = mount(() => <NeighborhoodGraphModal />);
    await vi.runAllTimersAsync();
    await settle(6);

    const nodes = container.querySelectorAll<SVGGElement>(".graph-node");
    expect(nodes.length).toBe(2);

    // Hover highlights neighbor node and connected edge
    nodes[1].dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    flush();
    expect(nodes[1].classList.contains("is-hovered")).toBe(true);
    expect(container.querySelector(".graph-edge")?.classList.contains("is-highlighted")).toBe(true);
    nodes[1].dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    flush();

    // Single-click non-center node re-centers after 220ms
    nodes[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250);
    await settle(6);
    expect(graphCenterId()).toBe(2);

    // Tab focus trap wraps forward and backward
    const modal = mustQuery<HTMLElement>(container, ".graph-modal");
    const focusables = Array.from(
      modal.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex]:not([tabindex="-1"])'),
    );
    focusables[focusables.length - 1].focus();
    pressKey(modal, "Tab");
    expect(document.activeElement).toBe(focusables[0]);
    pressKey(modal, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(focusables[focusables.length - 1]);

    // Filter list button closes modal and sets relatedTo filter
    const filterBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("Filter list"),
    );
    if (!filterBtn) throw new Error("Missing Filter list button");
    click(filterBtn);
    await settle(4);
    expect(graphModalOpen()).toBe(false);
    expect(state.filter.relatedTo).toBe(2);

    // Reopen and double-click jumps to node
    setState((d) => {
      d.selectedIndex = 0;
    });
    openGraphForBookmark(1);
    flush();
    await vi.runAllTimersAsync();
    await settle(6);
    const reopenedNodes = container.querySelectorAll<SVGGElement>(".graph-node");
    reopenedNodes[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await settle(6);
    expect(graphModalOpen()).toBe(false);
    expect(state.bookmarks[state.selectedIndex]?.id).toBe(2);

    // Reopen and press Enter on node
    setState((d) => {
      d.selectedIndex = 0;
    });
    openGraphForBookmark(1);
    flush();
    await vi.runAllTimersAsync();
    await settle(6);
    pressKey(container.querySelectorAll<SVGGElement>(".graph-node")[1], "Enter");
    await settle(6);
    expect(graphModalOpen()).toBe(false);
    expect(state.bookmarks[state.selectedIndex]?.id).toBe(2);

    // Backdrop click closes modal
    openGraphForBookmark(1);
    flush();
    await vi.runAllTimersAsync();
    await settle(6);
    mustQuery(container, "#graph-overlay").dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true }),
    );
    flush();
    expect(graphModalOpen()).toBe(false);
    vi.useRealTimers();
  });

  it("AuthOverlay covers unlock, encrypt, change, decrypt, validation, errors, and Cancel/Open other", async () => {
    setAuthMode("encrypt");
    flush();

    const container = mount(() => <AuthOverlay />);
    const passInput = mustQuery<HTMLInputElement>(container, "#auth-pass");
    const confirmInput = mustQuery<HTMLInputElement>(container, "#auth-pass-confirm");
    const currentInput = mustQuery<HTMLInputElement>(container, "#auth-current-pass");
    const form = mustQuery<HTMLFormElement>(container, "#auth-form");

    // Validation: empty passphrase
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(mustQuery(container, "#auth-error").textContent).toContain("Enter a passphrase");

    // Validation: minimum length
    setInputValue(passInput, "short");
    setInputValue(confirmInput, "short");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(mustQuery(container, "#auth-error").textContent).toContain("at least 12 characters");

    // Validation: mismatch
    setInputValue(passInput, "correct-horse-1");
    setInputValue(confirmInput, "correct-horse-2");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(mustQuery(container, "#auth-error").textContent).toContain("do not match");

    // Encrypt success
    setInputValue(confirmInput, "correct-horse-1");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(6);
    expect(mockTauri.encryptDatabase).toHaveBeenCalledWith("correct-horse-1", null);
    expect(authMode()).toBeNull();

    // Change mode: requires current passphrase
    setAuthMode("change");
    flush();
    setInputValue(passInput, "new-strong-pass");
    setInputValue(confirmInput, "new-strong-pass");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(mustQuery(container, "#auth-error").textContent).toContain("current passphrase");

    setInputValue(currentInput, "oldpass");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(6);
    expect(mockTauri.changePassphrase).toHaveBeenCalledWith(
      "oldpass",
      "new-strong-pass",
      null,
      null,
    );

    // Decrypt mode + Cancel
    setAuthMode("decrypt");
    flush();
    click(mustQuery(container, "#btn-auth-cancel"));
    expect(authMode()).toBeNull();

    setAuthMode("decrypt");
    flush();
    setInputValue(passInput, "oldpass");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(6);
    expect(mockTauri.decryptDatabase).toHaveBeenCalledWith("oldpass", null);

    // Unlock mode: Open another DB + unlock error + unlock success
    setAuthMode("unlock");
    flush();
    click(mustQuery(container, "#btn-auth-open-other"));
    await settle();
    expect(mockTauri.pickAndOpenDatabase).toHaveBeenCalledTimes(1);

    mockTauri.unlockDatabase.mockRejectedValueOnce(new Error("wrong password"));
    setInputValue(passInput, "bad");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(6);
    expect(mustQuery(container, "#auth-error").textContent).toContain("wrong password");

    setInputValue(passInput, "correct-horse");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(6);
    expect(mockTauri.unlockDatabase).toHaveBeenCalledWith("correct-horse", null);
    expect(authMode()).toBeNull();
  });

  it("WelcomeOverlay covers open/create buttons (success + error) and recent DB click/Enter/remove/clear", async () => {
    const seededRecents = [
      { name: "first.evermark", path: "/dbs/first.evermark" },
      { name: "second.evermark", path: "/dbs/second.evermark" },
    ];
    localStorage.setItem("bookmarks.recentDbs", JSON.stringify(seededRecents));
    setRecentDbs(seededRecents);
    mockTauri.openDatabasePath.mockResolvedValue(
      makeDbInfo({ name: "first.evermark", path: "/dbs/first.evermark" }),
    );
    flush();

    const container = mount(() => <WelcomeOverlay />);
    const rows = container.querySelectorAll<HTMLElement>(".welcome-recent-row");
    expect(rows).toHaveLength(2);

    click(rows[0]);
    await settle(6);
    expect(mockTauri.openDatabasePath).toHaveBeenCalledWith("/dbs/first.evermark");

    const updatedRows = container.querySelectorAll<HTMLElement>(".welcome-recent-row");
    pressKey(updatedRows[0], "Enter");
    await settle(6);
    expect(mockTauri.openDatabasePath).toHaveBeenCalledTimes(2);

    const rowsBeforeRemove = container.querySelectorAll<HTMLElement>(".welcome-recent-row");
    click(mustQuery(rowsBeforeRemove[0], ".welcome-recent-remove"));
    expect(recentDbs()).toHaveLength(1);

    click(mustQuery(container, "#btn-clear-recents"));
    expect(recentDbs()).toHaveLength(0);
    expect(mustQuery(container, "#welcome-recents-empty").classList.contains("hidden")).toBe(false);

    mockTauri.pickAndOpenDatabase.mockRejectedValueOnce(new Error("open cancelled"));
    click(mustQuery(container, "#btn-welcome-open"));
    await settle(6);
    expect(welcomeError()).toContain("open cancelled");

    mockTauri.pickAndCreateDatabase.mockRejectedValueOnce(new Error("disk read-only"));
    click(mustQuery(container, "#btn-welcome-new"));
    await settle(6);
    expect(welcomeError()).toContain("disk read-only");
    expect(state.bookmarks).toEqual([]);
  });
});
