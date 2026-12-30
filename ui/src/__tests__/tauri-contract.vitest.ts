import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function extractInvokeCommands(source: string): { commands: string[]; totalCalls: number } {
  const startMatch = source.match(/export const tauri\s*=\s*\{/);
  if (!startMatch || startMatch.index == null) {
    throw new Error("Could not locate `export const tauri = {` in ui/src/tauri.ts");
  }
  const bodyStart = startMatch.index + startMatch[0].length;
  const endIdx = source.indexOf("\n};", bodyStart);
  if (endIdx < 0) {
    throw new Error("Could not locate closing `};` for `export const tauri` in ui/src/tauri.ts");
  }
  const body = source.slice(bodyStart, endIdx);

  const callPattern = /\binvoke\s*(?=<|\()/g;
  const commands: string[] = [];
  let totalCalls = 0;

  for (const match of body.matchAll(callPattern)) {
    totalCalls += 1;
    let cursor = (match.index ?? 0) + match[0].length;
    if (body[cursor] === "<") {
      let depth = 0;
      while (cursor < body.length) {
        if (body[cursor] === "<") depth += 1;
        else if (body[cursor] === ">") {
          depth -= 1;
          if (depth === 0) {
            cursor += 1;
            break;
          }
        }
        cursor += 1;
      }
    }
    while (cursor < body.length && /\s/.test(body[cursor])) cursor += 1;
    if (body[cursor] !== "(") continue;
    const argMatch = body.slice(cursor + 1).match(/^\s*"([a-z0-9_]+)"/);
    if (argMatch) {
      commands.push(argMatch[1]);
    }
  }

  return { commands: Array.from(new Set(commands)), totalCalls };
}

describe("tauri IPC contract", () => {
  it("matches every frontend invoke command in ui/src/tauri.ts to a Rust handler in src/gui.rs", () => {
    const root = process.cwd();
    const tauriTs = readFileSync(resolve(root, "ui/src/tauri.ts"), "utf8");
    const guiRs = readFileSync(resolve(root, "src/gui.rs"), "utf8");

    const { commands: frontendCommands, totalCalls } = extractInvokeCommands(tauriTs);
    expect(totalCalls).toBeGreaterThan(20);
    expect(frontendCommands.length).toBe(totalCalls);
    expect(frontendCommands).toContain("get_bookmark_link_statuses");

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
