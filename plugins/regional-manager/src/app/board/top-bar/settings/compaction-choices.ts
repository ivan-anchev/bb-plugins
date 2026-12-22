import { compactAtRefusal, compactAtTokens, DEFAULT_COMPACT_AT, type CompactAt } from "../../../../model/compaction/compact-at.ts";

type Preset = {
  label: string;
  aside: string;
  compactAt: CompactAt | null;
};

export type Choices = {
  presets: Preset[];
  chosen: Preset | null;
  custom: { label: string; aside: string; draft: string } | null;
  value: string;
  pastWindow: string | null;
};

const PRESET_PERCENTS = [20, 30, 40, 50, 60, 75] as const;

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

function shortTokens(tokens: number): string {
  const thousands = Math.round(tokens / 1_000);
  return thousands < 1_000 ? `${thousands}k` : `${Number((tokens / 1_000_000).toFixed(2))}M`;
}

function preset(percent: number, window: number | null): Row {
  const reads: CompactAt = window === null ? { kind: "tokens", tokens: unknownWindowTokens(percent) } : { kind: "percent", percent };
  const isDefault = sameCompactAt(reads, defaultRow(window));
  const label = valueText(reads);
  return { label: isDefault ? `Default (${label})` : label, aside: window === null ? "" : shortTokens(compactAtTokens(reads, window)), compactAt: isDefault ? null : reads, reads };
}

type Row = Preset & { reads: CompactAt };

const defaultRow = (window: number | null): CompactAt => (window === null ? { kind: "tokens", tokens: unknownWindowTokens(DEFAULT_COMPACT_AT.percent) } : DEFAULT_COMPACT_AT);

const unknownWindowTokens = (percent: number): number => Math.round((compactAtTokens(null, null) * percent) / DEFAULT_COMPACT_AT.percent);

const exactText = (compactAt: CompactAt): string => (compactAt.kind === "percent" ? `${compactAt.percent}%` : `${compactAt.tokens / 1_000}k`);

const valueText = (compactAt: CompactAt): string => (compactAt.kind === "percent" ? `${compactAt.percent}%` : shortTokens(compactAt.tokens));

function otherUnit(compactAt: CompactAt, tokens: number, window: number | null): string {
  if (compactAt.kind === "percent") return shortTokens(tokens);
  return window === null ? "" : `${Math.round((tokens / window) * 100)}%`;
}

const bareUnit = (amount: number, window: number | null): "%" | "k" | "" => (window !== null ? "%" : amount < 1_000 ? "k" : "");
