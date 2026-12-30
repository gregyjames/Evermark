import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("tauri IPC contract", () => {
  it("matches every frontend invoke command in ui/src/tauri.ts to a Rust handler in src/gui.rs", () => {
    const root = process.cwd();
    const tauriTs = readFileSync(resolve(root, "ui/src/tauri.ts"), "utf8");
    const guiRs = readFileSync(resolve(root, "src/gui.rs"), "utf8");

    const invokeMatches = Array.from(tauriTs.matchAll(/invoke(?:<[^>]+>)?\(\s*"([a-z0-9_]+)"/g));
    const frontendCommands = Array.from(new Set(invokeMatches.map((m) => m[1])));
    expect(frontendCommands.length).toBeGreaterThan(20);

    const handlerMatch = guiRs.match(/tauri::generate_handler!\[([\s\S]*?)\]/);
    if (!handlerMatch) {
      throw new Error("Could not locate tauri::generate_handler![...] in src/gui.rs");
    }
    const rustHandlers = new Set(
      handlerMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter((s) => /^[a-z0-9_]+$/.test(s)),
    );

    const missing = frontendCommands.filter((cmd) => !rustHandlers.has(cmd));
    expect(missing).toEqual([]);
  });

  it("matches every frontend listen event name in ui/src/tauri.ts to Rust emit calls", () => {
    const root = process.cwd();
    const tauriTs = readFileSync(resolve(root, "ui/src/tauri.ts"), "utf8");
    const rustDir = resolve(root, "src");
    const rustSource = readdirSync(rustDir)
      .filter((f) => f.endsWith(".rs"))
      .map((f) => readFileSync(resolve(rustDir, f), "utf8"))
      .join("\n");

    const listenMatches = Array.from(tauriTs.matchAll(/listen(?:<[^>]+>)?\(\s*"([a-z0-9-]+)"/g));
    const events = Array.from(new Set(listenMatches.map((m) => m[1])));
    expect(events.length).toBeGreaterThanOrEqual(3);

    const missing = events.filter((evt) => !rustSource.includes(`"${evt}"`));
    expect(missing).toEqual([]);
  });
});
