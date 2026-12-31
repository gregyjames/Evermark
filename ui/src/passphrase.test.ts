import { describe, expect, it } from "bun:test";
import { assessPassphrase, MIN_PASSPHRASE_LENGTH } from "./passphrase";

describe("assessPassphrase", () => {
  it("flags empty and short passphrases as weak", () => {
    expect(assessPassphrase("").meetsMinLength).toBe(false);
    expect(assessPassphrase("short").level).toBe("weak");
    expect(assessPassphrase("a".repeat(MIN_PASSPHRASE_LENGTH - 1)).meetsMinLength).toBe(false);
  });

  it("accepts 12+ character passphrases and rewards length/variety", () => {
    const basic = assessPassphrase("aaaaaaaaaaaa");
    expect(basic.meetsMinLength).toBe(true);
    expect(basic.level).toBe("fair");

    const good = assessPassphrase("correct-horse-99");
    expect(good.meetsMinLength).toBe(true);
    expect(good.score).toBeGreaterThanOrEqual(3);

    const strong = assessPassphrase("correct horse battery staple! 2026");
    expect(strong.level).toBe("strong");
    expect(strong.score).toBe(4);
  });

  it("counts Unicode code points rather than UTF-16 code units", () => {
    expect(assessPassphrase("😀".repeat(6)).meetsMinLength).toBe(false);
    expect(assessPassphrase("😀".repeat(12)).meetsMinLength).toBe(true);
  });
});
