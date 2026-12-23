/**
 * The fictional FPX bank list of the local demo (plain text names, no logos). Every
 * choice opens the same simulated bank page; nothing here contacts a real bank.
 */
export const DEMO_FPX_BANKS = [
  "Affin Bank", "Alliance Bank", "AmBank", "Bank Islam", "Bank Muamalat", "Bank Rakyat", "BSN",
  "CIMB Bank", "Hong Leong Bank", "HSBC Bank", "Maybank", "Public Bank", "RHB Bank", "UOB Bank",
] as const;

/** The list index of a submitted or URL bank choice, or null when it is not one of the demo banks. */
export function demoBankChoice(value: unknown): number | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,2}$/.test(text)) return null;
  const index = Number(text);
  return index < DEMO_FPX_BANKS.length ? index : null;
}

/** Text badge for the simulated bank page ("Hong Leong Bank" -> "HL", "CIMB Bank" -> "CIMB"). Not a logo. */
export function demoBankInitials(name: string) {
  const words = name.replace(/\bBank\b/g, "").trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) return words.map((word) => word[0]).join("").slice(0, 3).toUpperCase();
  const word = words[0] || name;
  return word.slice(0, word.length <= 4 ? 4 : 3).toUpperCase();
}
