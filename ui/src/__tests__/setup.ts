import { afterEach, beforeEach, vi } from "vitest";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof globalThis.requestAnimationFrame === "undefined") {
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0) as unknown as number;
}

if (typeof globalThis.cancelAnimationFrame === "undefined") {
  globalThis.cancelAnimationFrame = (id: number) => clearTimeout(id);
}

if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
}

if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

vi.mock("../sylva", () => ({
  syncSylvaBackdrop: vi.fn(),
  cueWelcomeButterfly: vi.fn(),
  cueWelcomePulse: vi.fn(),
}));

vi.mock("../tauri", async () => {
  const { createMockTauriModule } = await import("./tauriMock");
  return createMockTauriModule();
});

const SOLID_DIAGNOSTIC_RE = /\[[A-Z][A-Z0-9_]{3,}\]/;

let solidWarnings: string[] = [];
let warnSpy: ReturnType<typeof vi.spyOn> | null = null;

beforeEach(() => {
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
    writable: true,
  });

  solidWarnings = [];
  warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    const message = args.map((a) => String(a)).join(" ");
    if (SOLID_DIAGNOSTIC_RE.test(message)) {
      solidWarnings.push(message);
    }
  });
});

afterEach(() => {
  warnSpy?.mockRestore();
  warnSpy = null;
  if (solidWarnings.length > 0) {
    const msgs = solidWarnings.join("\n");
    solidWarnings = [];
    throw new Error(`Unexpected Solid 2.0 diagnostic warning(s):\n${msgs}`);
  }
});
