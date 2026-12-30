import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ShortcutsModal } from "../components/ShortcutsModal";
import { setShortcutsModalOpen, shortcutsModalOpen } from "../store";
import { resetMockTauri, resetStore } from "./mockTauri";
import { cleanupMounts, click, mount, mustQuery } from "./testUtils";

describe("ShortcutsModal", () => {
  beforeEach(() => {
    resetMockTauri();
    resetStore();
  });

  afterEach(() => {
    cleanupMounts();
  });

  it("is hidden when closed and renders all shortcut groups when open", () => {
    const container = mount(() => <ShortcutsModal />);
    expect(container.querySelector("#shortcuts-overlay")).toBeNull();

    setShortcutsModalOpen(true);
    flush();

    const overlay = mustQuery(container, "#shortcuts-overlay");
    expect(overlay.textContent).toContain("Navigation");
    expect(overlay.textContent).toContain("Bookmarks");
    expect(overlay.textContent).toContain("Library & Editor");
    expect(overlay.textContent).toContain("Open neighborhood graph");
    expect(overlay.textContent).toContain("Save & close notes editor");
  });

  it("closes via close button and backdrop mousedown", () => {
    setShortcutsModalOpen(true);
    flush();

    const container = mount(() => <ShortcutsModal />);
    click(mustQuery(container, "#btn-shortcuts-close"));
    expect(shortcutsModalOpen()).toBe(false);
    expect(container.querySelector("#shortcuts-overlay")).toBeNull();

    setShortcutsModalOpen(true);
    flush();
    const overlay = mustQuery(container, "#shortcuts-overlay");
    const innerModal = mustQuery(container, ".shortcuts-modal");
    innerModal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    flush();
    expect(shortcutsModalOpen()).toBe(true);

    overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    flush();
    expect(shortcutsModalOpen()).toBe(false);
  });
});
