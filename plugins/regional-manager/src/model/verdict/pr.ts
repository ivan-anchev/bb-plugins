import { z } from "zod";
import { commitSchema, type HandoffId } from "../agent/handoff.ts";
import { diffStatSchema } from "../changes/diff-stat.ts";

export const forgeSchema = z.enum(["github", "gitlab"]);
export type Forge = z.infer<typeof forgeSchema>;

export const FORGE = {
  github: { name: "GitHub", cli: "gh", short: "PR", noun: "pull request", sigil: "#", close: "gh pr close", filesPath: "/files" },
  gitlab: { name: "GitLab", cli: "glab", short: "MR", noun: "merge request", sigil: "!", close: "glab mr close", filesPath: "/diffs" },
} as const satisfies Record<Forge, { name: string; cli: string; short: string; noun: string; sigil: string; close: string; filesPath: string }>;

const prNumberShape = { forge: forgeSchema.default("github"), number: z.number().int().positive() };
export const prNumberSchema = z.object(prNumberShape);
export type PrNumber = z.infer<typeof prNumberSchema>;

export const prRef = (pr: PrNumber): string => `${FORGE[pr.forge].sigil}${pr.number}`;

export const prName = (pr: PrNumber): string => `${FORGE[pr.forge].short} ${prRef(pr)}`;

export const prFilesUrl = (pr: Pick<PrSnapshot, "forge" | "url">): string => `${pr.url}${FORGE[pr.forge].filesPath}`;

const ciSchema = z.enum(["none", "pending", "pass", "fail", "blocked"]);

const prReadShape = {
  ...prNumberShape,
  url: z.url(),
  state: z.enum(["open", "merged", "closed"]),
  draft: z.boolean(),
  review: z.enum(["approved", "changes-requested", "unresolved-discussions", "none"]),
  ci: ciSchema,
  headSha: commitSchema,
  failedChecks: z.array(z.string()),
  diff: diffStatSchema.nullable().default(null),
};

export const prSnapshotSchema = z.union([
  z.object({ ...prReadShape, forge: z.literal("github").default("github") }),
  z.object({ ...prReadShape, forge: z.literal("gitlab"), unresolvedDiscussions: z.number().int().nonnegative().nullable().default(null) }),
]);
export type PrSnapshot = z.infer<typeof prSnapshotSchema>;

export const prBadgeSchema = z.object(prReadShape).pick({ forge: true, number: true, url: true, state: true, draft: true, ci: true, failedChecks: true });
export type PrBadgeFacts = z.infer<typeof prBadgeSchema>;

type PrFound = { snapshot: PrSnapshot; headSeenAt: number; readAt: number; handoffAtRead: HandoffId | null };

export const prUnavailableSchema = z.object({ kind: z.enum(["persistent", "transient"]), reason: z.string(), forge: forgeSchema.nullable().default(null) });
export type PrUnavailable = z.infer<typeof prUnavailableSchema>;

export const statusLabel = (forge: Forge | null): string => `${FORGE[forge ?? "github"].short} status unavailable`;

export type BranchesRead = { kind: "read"; prs: Map<string, PrSnapshot | null> } | { kind: "unavailable"; unavailable: PrUnavailable };

export type PrRead = { kind: "read"; pr: PrSnapshot | null } | { kind: "unread"; reason: string };

export type PrStatus = ({ snapshot: null } | PrFound) & { unavailable: PrUnavailable | null };

export const prChangeSchema = z.enum(["opened", "reopened", "merged", "closed", "ci-passed", "ci-failed", "approved", "changes-requested", "unresolved-discussions", "new-unresolved-discussion"]);
type PrChange = z.infer<typeof prChangeSchema>;

export const PR_CHANGE_WORDS: Record<PrChange, string> = {
  opened: "opened",
  reopened: "reopened",
  merged: "merged",
  closed: "closed",
  "ci-passed": "CI passed",
  "ci-failed": "CI failed",
  approved: "approved",
  "changes-requested": "changes requested",
  "unresolved-discussions": "unresolved discussions",
  "new-unresolved-discussion": "new unresolved discussion",
};

export function meaningfulChanges(before: PrSnapshot | null, after: PrSnapshot): PrChange[] {
  if (before === null || (after.forge === "gitlab" && before.number !== after.number)) return after.state === "open" ? ["opened", ...feedbackFirstSeen(after)] : [after.state];
  const changes: PrChange[] = [];
  if (before.state !== after.state) changes.push(after.state === "open" ? "reopened" : after.state);
  if (before.ci !== after.ci && (after.ci === "pass" || after.ci === "fail")) changes.push(after.ci === "pass" ? "ci-passed" : "ci-failed");
  changes.push(...(after.forge === "gitlab" ? mrReviewChanges(before, after) : prReviewChanges(before, after)));
  return changes;
}

const prReviewChanges = (before: PrSnapshot, after: PrSnapshot): PrChange[] => (before.review !== after.review && after.review !== "none" ? [after.review] : []);

function mrReviewChanges(before: PrSnapshot, after: Extract<PrSnapshot, { forge: "gitlab" }>): PrChange[] {
  const changes: PrChange[] = before.review !== after.review && (after.review === "approved" || after.review === "changes-requested") ? [after.review] : [];
  const was = before.forge === "gitlab" ? before.unresolvedDiscussions : null;
  const is = after.unresolvedDiscussions;
  if (was !== null && is !== null && is > was) changes.push(was === 0 ? "unresolved-discussions" : "new-unresolved-discussion");
  return changes;
}

function feedbackFirstSeen(pr: PrSnapshot): PrChange[] {
  return pr.forge === "gitlab" && (pr.review === "changes-requested" || pr.review === "unresolved-discussions") ? [pr.review] : [];
}

export const ciRunning = (pr: PrSnapshot): boolean => pr.state === "open" && pr.ci === "pending";

export const ciVerdictSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("no-checks"), ...prNumberShape }),
  z.object({ kind: z.literal("pass"), ...prNumberShape }),
  z.object({ kind: z.literal("fail"), ...prNumberShape, failedChecks: z.array(z.string()) }),
  z.object({ kind: z.literal("not-checked"), reason: z.string() }),
]);
export type CiVerdict = z.infer<typeof ciVerdictSchema>;

export type CiFailure = Extract<CiVerdict, { kind: "fail" }>;

export const ciFailureIn = ({ forge, number, failedChecks }: Pick<PrSnapshot, "forge" | "number" | "failedChecks">): CiFailure => ({ kind: "fail", forge, number, failedChecks });

export type Ci = CiVerdict | { kind: "waiting"; number: number | null };

const CHECKS_GRACE_MS = 5 * 60_000;

type Claim = { id: HandoffId; headSha: string; prUrl: string | null };

export function ciOf({ id, headSha, prUrl }: Claim, status: PrStatus | null): Ci {
  const found = status !== null && status.snapshot !== null ? status : null;
  if (found === null && prUrl === null) return { kind: "none" };
  const finished = found !== null && found.snapshot.headSha === headSha ? finishedOnHead(found) : null;
  if (finished !== null) return finished;
  if (status?.unavailable?.kind === "persistent") return { kind: "not-checked", reason: `${statusLabel(status.unavailable.forge)}: ${status.unavailable.reason}` };
  if (found !== null && found.snapshot.state !== "open" && found.handoffAtRead === id) return { kind: "not-checked", reason: `${prRef(found.snapshot)} was ${found.snapshot.state} before CI finished on this commit` };
  return { kind: "waiting", number: found?.snapshot.number ?? null };
}

function finishedOnHead({ snapshot: pr, headSeenAt, readAt }: PrFound): CiVerdict | null {
  const { forge, number } = pr;
  switch (pr.ci) {
    case "pass":
      return { kind: "pass", forge, number };
    case "fail":
      return ciFailureIn(pr);
    case "blocked":
      return { kind: "not-checked", reason: `${prRef(pr)}'s pipeline is blocked on a manual job nobody has played` };
    case "pending":
      return null;
    case "none":
      return readAt - headSeenAt >= CHECKS_GRACE_MS ? { kind: "no-checks", forge, number } : null;
    default:
      return pr.ci satisfies never;
  }
}

const NAME_SPAN_CAP = 100;

const UNQUOTABLE = /[\s\p{Cc}\p{Cf}\p{Bidi_Control}\p{Zl}\p{Zp}]+/gu;

export const checkNamesText = (names: readonly string[]): string => names.map((name) => `\`${quotable(name)}\``).join(", ");

function quotable(name: string): string {
  const flat = [...name.replaceAll("`", "'").replace(UNQUOTABLE, " ").trim()];
  const room = NAME_SPAN_CAP - 2;
  return flat.length <= room ? flat.join("") : `${flat.slice(0, room - 1).join("")}…`;
}
