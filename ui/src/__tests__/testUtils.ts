import { type JSX, render } from "@solidjs/web";
import { flush } from "solid-js";

const disposers: Array<() => void> = [];

export function mount(view: () => JSX.Element): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const dispose = render(view, container);
  flush();
  disposers.push(() => {
    dispose();
    container.remove();
  });
  return container;
}

export function cleanupMounts(): void {
  while (disposers.length > 0) {
    disposers.pop()?.();
  }
}

export async function settle(ticks = 3): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
    flush();
  }
}

export function mustQuery<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) {
    throw new Error(`Expected element matching "${selector}" to exist`);
  }
  return el;
}

export function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
}

export function setSelectValue(el: HTMLSelectElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
}

export function click(el: HTMLElement): void {
  el.click();
  flush();
}

export function pressKey(
  target: EventTarget,
  key: string,
  init: Omit<KeyboardEventInit, "key"> = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  flush();
  return event;
}

export function createDragEvent(
  type: string,
  options: {
    files?: File[];
    types?: string[];
    data?: Record<string, string>;
  } = {},
): Event {
  const store = new Map<string, string>(Object.entries(options.data ?? {}));
  const files = options.files ?? [];
  const types = options.types ?? (files.length > 0 ? ["Files"] : Array.from(store.keys()));
  const dataTransfer = {
    dropEffect: "none",
    effectAllowed: "all",
    files,
    items: files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f })),
    types,
    setData: (format: string, value: string) => {
      store.set(format, value);
    },
    getData: (format: string) => store.get(format) ?? "",
    clearData: (format?: string) => {
      if (format) store.delete(format);
      else store.clear();
    },
  };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: dataTransfer,
    configurable: true,
  });
  return event;
}
