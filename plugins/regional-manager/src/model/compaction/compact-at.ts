import { z } from "zod";

export const compactAtSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("percent"), percent: z.number() }),
  z.object({ kind: z.literal("tokens"), tokens: z.number().int() }),
]);
export type CompactAt = z.infer<typeof compactAtSchema>;

export const DEFAULT_COMPACT_AT = { kind: "percent", percent: 40 } as const satisfies CompactAt;

const UNKNOWN_WINDOW_TOKENS = 400_000;

const PERCENT = { min: 10, max: 90 };
const MIN_TOKENS = 50_000;

export function compactAtTokens(compactAt: CompactAt | null, window: number | null): number {
  const threshold = compactAt ?? DEFAULT_COMPACT_AT;
  switch (threshold.kind) {
    case "percent":
      return window === null ? UNKNOWN_WINDOW_TOKENS : Math.round((window * threshold.percent) / 100);
    case "tokens":
      return threshold.tokens;
    default:
      return threshold satisfies never;
  }
}

type Usage = { usedTokens: number; modelContextWindow: number };

export const afterCompactionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("awaiting"), afterTurnSeq: z.number().int() }),
  z.object({ kind: z.literal("measured"), turnSeq: z.number().int(), turnId: z.string(), usedTokens: z.number().int(), settled: z.boolean() }),
]);
export type AfterCompaction = z.infer<typeof afterCompactionSchema>;

const REGROWTH = 0.1;

export function compactionDue({ usedTokens, modelContextWindow }: Usage, compactAt: CompactAt | null, after: AfterCompaction | null): boolean {
  return usedTokens >= compactAtTokens(compactAt, modelContextWindow) && regrown(usedTokens, modelContextWindow, after);
}

function regrown(usedTokens: number, window: number, after: AfterCompaction | null): boolean {
  if (after === null) return true;
  switch (after.kind) {
    case "awaiting":
      return false;
    case "measured":
      return usedTokens >= after.usedTokens + REGROWTH * window;
    default:
      return after satisfies never;
  }
}

export function compactAtText(compactAt: CompactAt | null): string {
  if (compactAt === null) return `the default, ${compactAtText(DEFAULT_COMPACT_AT)}`;
  switch (compactAt.kind) {
    case "percent":
      return `${compactAt.percent}% of your context window`;
    case "tokens":
      return `${tokensText(compactAt.tokens)} tokens`;
    default:
      return compactAt satisfies never;
  }
}

export function compactAtRefusal(compactAt: CompactAt): string | null {
  switch (compactAt.kind) {
    case "percent":
      return compactAt.percent < PERCENT.min || compactAt.percent > PERCENT.max ? `${compactAt.percent}% can't be set: compact at ${PERCENT.min}% to ${PERCENT.max}% of the context window.` : null;
    case "tokens":
      return compactAt.tokens < MIN_TOKENS ? `${tokensText(compactAt.tokens)} tokens can't be set: compact at ${tokensText(MIN_TOKENS)} tokens or more.` : null;
    default:
      return compactAt satisfies never;
  }
}

const tokensText = (tokens: number): string => tokens.toLocaleString("en-US");
