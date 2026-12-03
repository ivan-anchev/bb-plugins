// What the Compaction submenu offers for one threshold and window: six presets as a share of the
// model's context window, or as tokens while the window is unknown, the default named in its row;
// Custom for any other value; the words the Settings menu shows for the one set; and a warning when
// it comes to the whole window or more. A typed Custom value is read here too.
import { compactAtRefusal, compactAtTokens, DEFAULT_COMPACT_AT, type CompactAt } from "../../../../model/compaction/compact-at.ts";

/** One row a reader can choose: what it reads, the tokens it comes to beside it, and what choosing it sets. */
type Preset = {
  /** "30%" or "Default (40%)"; with the window unknown, "300k" or "Default (400k)". */
  label: string;
  /** The tokens it comes to, in quiet type: "78k". Empty with the window unknown, where the label is tokens. */
  aside: string;
  /** What choosing it sets: null for the default. */
  compactAt: CompactAt | null;
};

export type Choices = {
  presets: Preset[];
  /** The preset the threshold is, or null when it is a custom value. */
  chosen: Preset | null;
  /**
   * The Custom row once a custom value is set ("Custom (55%)", beside its tokens), and the value
   * exactly as its field starts ("258.4k" where the label rounds to 258k); null while a preset is chosen.
   */
  custom: { label: string; aside: string; draft: string } | null;
  /** The threshold in the Settings menu's words: "Default (40%)", "55%", "300k". */
  value: string;
  /** Why the threshold can't work, when it comes to the model's whole window or more. */
  pastWindow: string | null;
};

const PRESET_PERCENTS = [20, 30, 40, 50, 60, 75] as const;

/** The submenu's choices for `compactAt` (null: the default) on a model whose window is `window` (null: unknown). */
export function compactionChoices(compactAt: CompactAt | null, window: number | null): Choices {
  const presets = PRESET_PERCENTS.map((percent) => preset(percent, window));
  const threshold = compactAt ?? defaultRow(window);
  const chosen = presets.find((row) => sameCompactAt(row.reads, threshold)) ?? null;
  const tokens = compactAtTokens(threshold, window);
  return {
    presets,
    chosen,
    custom: chosen === null ? { label: `Custom (${valueText(threshold)})`, aside: otherUnit(threshold, tokens, window), draft: exactText(threshold) } : null,
    value: chosen?.label ?? valueText(threshold),
    pastWindow: window !== null && tokens >= window ? `${shortTokens(tokens)} is at or past this model's ${shortTokens(window)} context window, so the manager would never compact.` : null,
  };
}

/**
 * A typed Custom value: a percent ("55" or "55%") while the window is known, or tokens ("300k",
 * "1.2m", "300000"); or why it can't be set. A value the default row already offers is the default.
 */
export function parseCustom(text: string, window: number | null): { compactAt: CompactAt | null } | { refusal: string } {
  const typed = /^(\d+(?:\.\d+)?)(%|k|m)?$/.exec(text.trim().toLowerCase().replace(/[\s,_]/g, ""));
  if (typed === null) return { refusal: window === null ? "Type tokens, as 300k." : "Type a percent, as 55, or tokens, as 300k." };
  const amount = Number(typed[1]);
  const unit = typed[2] ?? bareUnit(amount, window);
  if (unit === "%" && window === null) return { refusal: "With the window unknown, type tokens, as 300k." };
  const compactAt: CompactAt = unit === "%" ? { kind: "percent", percent: amount } : { kind: "tokens", tokens: Math.round(amount * (unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1)) };
  const refusal = compactAtRefusal(compactAt);
  if (refusal !== null) return { refusal };
  return { compactAt: sameCompactAt(compactAt, defaultRow(window)) ? null : compactAt };
}

/** Whether two thresholds are the same one (null: the default). */
export function sameCompactAt(a: CompactAt | null, b: CompactAt | null): boolean {
  if (a === null || b === null) return a === b;
  switch (a.kind) {
    case "percent":
      return b.kind === "percent" && a.percent === b.percent;
    case "tokens":
      return b.kind === "tokens" && a.tokens === b.tokens;
    default:
      return a satisfies never;
  }
}

/** Tokens as short as a row allows: 52k, 400k, 1M, 1.25M. */
function shortTokens(tokens: number): string {
  const thousands = Math.round(tokens / 1_000);
  return thousands < 1_000 ? `${thousands}k` : `${Number((tokens / 1_000_000).toFixed(2))}M`;
}

// ------------------------------------------------------------------ layer 2

/**
 * The preset at `percent`: that share of a known window, or, while the window is unknown, that
 * share of the window the unknown-window default stands for (40% is 400k, so 30% is 300k).
 */
function preset(percent: number, window: number | null): Row {
  const reads: CompactAt = window === null ? { kind: "tokens", tokens: unknownWindowTokens(percent) } : { kind: "percent", percent };
  const isDefault = sameCompactAt(reads, defaultRow(window));
  const label = valueText(reads);
  return { label: isDefault ? `Default (${label})` : label, aside: window === null ? "" : shortTokens(compactAtTokens(reads, window)), compactAt: isDefault ? null : reads, reads };
}

/** A preset and the threshold it reads as, the default's included. */
type Row = Preset & { reads: CompactAt };

/** The threshold the default row reads as. why: a Custom value equal to it is stored as the default, which follows the default if it ever changes. */
const defaultRow = (window: number | null): CompactAt => (window === null ? { kind: "tokens", tokens: unknownWindowTokens(DEFAULT_COMPACT_AT.percent) } : DEFAULT_COMPACT_AT);

const unknownWindowTokens = (percent: number): number => Math.round((compactAtTokens(null, null) * percent) / DEFAULT_COMPACT_AT.percent);

/** A threshold as parseCustom reads it back unchanged: why, confirming a field nobody edited must save the same value. */
const exactText = (compactAt: CompactAt): string => (compactAt.kind === "percent" ? `${compactAt.percent}%` : `${compactAt.tokens / 1_000}k`);

const valueText = (compactAt: CompactAt): string => (compactAt.kind === "percent" ? `${compactAt.percent}%` : shortTokens(compactAt.tokens));

/** A custom value in the unit its label isn't in: a percent's tokens, or a token count's share of a known window. */
function otherUnit(compactAt: CompactAt, tokens: number, window: number | null): string {
  if (compactAt.kind === "percent") return shortTokens(tokens);
  return window === null ? "" : `${Math.round((tokens / window) * 100)}%`;
}

/**
 * A bare number's unit: a percent while the window is known, as the rows read; with it unknown,
 * thousands of tokens ("450" is 450k), the rows' unit, unless it is already a token count ("450000").
 */
const bareUnit = (amount: number, window: number | null): "%" | "k" | "" => (window !== null ? "%" : amount < 1_000 ? "k" : "");
