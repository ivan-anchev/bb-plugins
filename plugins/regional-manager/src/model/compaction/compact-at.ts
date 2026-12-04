// When a regional manager's context is compacted: its own threshold, as a share of its model's
// context window or as a token count, the token count that threshold comes to, and whether a wake
// compacts it.
import { z } from "zod";

/** The threshold the user set for one regional manager; null where one is taken means the default (DEFAULT_COMPACT_AT). */
export const compactAtSchema = z.discriminatedUnion("kind", [
  // why any number: the menu's presets are whole, but a share like 22.5% is as valid; the bounds are compactAtRefusal's, in the plugin's words.
  z.object({ kind: z.literal("percent"), percent: z.number() }),
  z.object({ kind: z.literal("tokens"), tokens: z.number().int() }),
]);
export type CompactAt = z.infer<typeof compactAtSchema>;

/** The threshold of a manager the user set none for. */
export const DEFAULT_COMPACT_AT = { kind: "percent", percent: 40 } as const satisfies CompactAt;

/** A percent's token count while the window is unknown. why rare: bb reports usage and its window together, so this only shows before a manager's first turn. */
const UNKNOWN_WINDOW_TOKENS = 400_000;

const PERCENT = { min: 10, max: 90 };
const MIN_TOKENS = 50_000;

/**
 * The token count the threshold comes to on a model whose window is `window` (null: unknown). A
 * token count is kept as it is, even past the window: the reader compares the two and warns.
 */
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

/** A manager's context use as bb last measured it: the tokens it holds, of its model's window. */
type Usage = { usedTokens: number; modelContextWindow: number };

/**
 * What the plugin knows of its own last compaction of a manager, which the loop guard reads (null:
 * it never compacted it). It compacts before a wake, and what that wake's turn ends at is what the
 * compaction left: `awaiting` until that turn is measured, the compaction's own turn being the
 * first to start after the turn `afterTurnSeq` started and the wake's the second. `measured`
 * holds that turn's reading, which a later reading of the same turn refines (a provider can
 * measure a turn after it ends) until a later turn starts and `settled` fixes it. Nothing else
 * moves it, a compaction the plugin didn't make included, until the plugin compacts again.
 */
export const afterCompactionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("awaiting"), afterTurnSeq: z.number().int() }),
  z.object({ kind: z.literal("measured"), turnSeq: z.number().int(), turnId: z.string(), usedTokens: z.number().int(), settled: z.boolean() }),
]);
export type AfterCompaction = z.infer<typeof afterCompactionSchema>;

/**
 * How far, as a share of the window, a manager's context must grow past what the plugin's last
 * compaction left before the plugin compacts it again. why: a threshold below what a compaction
 * leaves, the context's fixed overhead, would otherwise compact on every wake.
 */
const REGROWTH = 0.1;

/**
 * Whether the plugin compacts a manager's context before waking it: its use is at its threshold or
 * past it, and, after a compaction of the plugin's (`after`), the wake it compacted before was
 * measured and use has grown by REGROWTH of the window since.
 */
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

/** The threshold in words, for the manager told of a change: "30% of your context window", or "the default, 40% of your context window". */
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

/** Why the user can't set this threshold, or null when they can: a percent from 10 to 90, or at least 50,000 tokens. */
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
