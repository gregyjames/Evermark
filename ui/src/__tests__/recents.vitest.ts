import { beforeEach, describe, expect, it } from "vitest";
import { loadRecentDbs, RECENT_DBS_KEY, recordRecentDb, removeRecentDbEntry } from "../recents";
import { makeDbInfo } from "./tauriMock";

describe("recents", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns empty array when storage is empty, malformed, non-array, or contains invalid items", () => {
    expect(loadRecentDbs()).toEqual([]);

    localStorage.setItem(RECENT_DBS_KEY, "{not valid json");
    expect(loadRecentDbs()).toEqual([]);

    localStorage.setItem(RECENT_DBS_KEY, JSON.stringify({ path: "/a", name: "a" }));
    expect(loadRecentDbs()).toEqual([]);

    localStorage.setItem(
      RECENT_DBS_KEY,
      JSON.stringify([
        null,
        { path: "", name: "empty" },
        { path: "/valid", name: "" },
        { path: 123, name: "bad" },
        { path: "/ok.evermark", name: "ok.evermark" },
      ]),
    );
    expect(loadRecentDbs()).toEqual([{ path: "/ok.evermark", name: "ok.evermark" }]);
  });

  it("deduplicates by path, promotes most recent to top, caps at 6, and ignores unopened DBs", () => {
    recordRecentDb(makeDbInfo({ opened: false, path: "/ignored.evermark", name: "ignored" }));
    recordRecentDb(makeDbInfo({ opened: true, path: "", name: "empty" }));
    expect(loadRecentDbs()).toEqual([]);

    for (let i = 1; i <= 7; i += 1) {
      recordRecentDb(makeDbInfo({ path: `/db/${i}.evermark`, name: `${i}.evermark` }));
    }
    const afterCap = loadRecentDbs();
    expect(afterCap).toHaveLength(6);
    expect(afterCap[0]).toEqual({ path: "/db/7.evermark", name: "7.evermark" });
    expect(afterCap[5]).toEqual({ path: "/db/2.evermark", name: "2.evermark" });

    const promoted = recordRecentDb(makeDbInfo({ path: "/db/3.evermark", name: "3.evermark" }));
    expect(promoted).toHaveLength(6);
    expect(promoted[0]).toEqual({ path: "/db/3.evermark", name: "3.evermark" });
    expect(promoted.filter((r) => r.path === "/db/3.evermark")).toHaveLength(1);
  });

  it("removes a matching recent DB entry and persists the update", () => {
    recordRecentDb(makeDbInfo({ path: "/db/a.evermark", name: "a.evermark" }));
    recordRecentDb(makeDbInfo({ path: "/db/b.evermark", name: "b.evermark" }));

    const next = removeRecentDbEntry("/db/a.evermark");
    expect(next).toEqual([{ path: "/db/b.evermark", name: "b.evermark" }]);
    expect(loadRecentDbs()).toEqual([{ path: "/db/b.evermark", name: "b.evermark" }]);
  });
});
