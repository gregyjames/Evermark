export const MIN_PASSPHRASE_LENGTH = 12;

export type PassphraseStrengthLevel = "weak" | "fair" | "good" | "strong";

export interface PassphraseAssessment {
  level: PassphraseStrengthLevel;
  score: number;
  label: string;
  hint: string;
  meetsMinLength: boolean;
}

export function passphraseLength(passphrase: string): number {
  return Array.from(passphrase).length;
}

export function assessPassphrase(passphrase: string): PassphraseAssessment {
  const chars = Array.from(passphrase);
  const len = chars.length;
  const meetsMinLength = len >= MIN_PASSPHRASE_LENGTH;

  if (len === 0) {
    return {
      level: "weak",
      score: 0,
      label: "Too short",
      hint: `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`,
      meetsMinLength: false,
    };
  }

  let classes = 0;
  if (/[a-z]/.test(passphrase)) classes += 1;
  if (/[A-Z]/.test(passphrase)) classes += 1;
  if (/\d/.test(passphrase)) classes += 1;
  if (/[^a-zA-Z0-9\s]/.test(passphrase)) classes += 1;

  const uniqueRatio = new Set(chars).size / len;
  const words = passphrase
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length;

  let points = 0;
  if (len >= 12) points += 1;
  if (len >= 16) points += 1;
  if (len >= 22 || words >= 4) points += 1;
  if (classes >= 3) points += 1;
  if (uniqueRatio < 0.45 && len >= 6) points -= 1;

  const score = Math.max(1, Math.min(4, points));

  if (!meetsMinLength) {
    return {
      level: "weak",
      score: 1,
      label: "Weak",
      hint: `At least ${MIN_PASSPHRASE_LENGTH} characters required (${len}/${MIN_PASSPHRASE_LENGTH}).`,
      meetsMinLength: false,
    };
  }

  if (score <= 1) {
    return {
      level: "fair",
      score: 2,
      label: "Fair",
      hint: "Add length, words, or symbols for stronger protection.",
      meetsMinLength: true,
    };
  }

  if (score === 2) {
    return {
      level: "fair",
      score: 2,
      label: "Fair",
      hint: "Try a longer passphrase with mixed words or symbols.",
      meetsMinLength: true,
    };
  }

  if (score === 3) {
    return {
      level: "good",
      score: 3,
      label: "Good",
      hint: "Solid passphrase.",
      meetsMinLength: true,
    };
  }

  return {
    level: "strong",
    score: 4,
    label: "Strong",
    hint: "Excellent passphrase strength.",
    meetsMinLength: true,
  };
}
