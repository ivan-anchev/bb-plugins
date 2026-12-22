import type { Check, HandoffCheck, StoredCheck } from "../check.ts";
import { holds, type Review, type ReviewFinding, type Triaged } from "../review.ts";
import { heldFindings, withReview, type Verdict } from "../verdict.ts";

type ReviewedCheck = HandoffCheck & { review: Extract<Review, { state: "reported" }>; verdict: Extract<Verdict, { state: "returned" }> };

export type Delta = { kind: "first" } | { kind: "after"; base: ReviewedCheck; blocking: Triaged[]; known: Triaged[] };

export function deltaOf(earlier: readonly Check[]): Delta {
  const reviewed = earlier.filter(isReviewed);
  const base = reviewed.at(-1);
  if (base === undefined) return { kind: "first" };
  const blocking = blockingOf(base);
  return { kind: "after", base, blocking, known: knownOf(reviewed, blocking) };
}

type Blocking = { kind: "first" } | { kind: "after"; blocking: readonly ReviewFinding[] };

export function triageList(review: Review, delta: Blocking): ReviewFinding[] {
  switch (review.state) {
    case "reported":
      return review.findings;
    case "missed":
      return delta.kind === "after" ? delta.blocking.map(unfixed) : [];
    case "none":
    case "queued":
    case "running":
      return [];
    default:
      return review satisfies never;
  }
}

export const unfixed = ({ title, file, line, severity, claim }: ReviewFinding): ReviewFinding => ({ title, file, line, severity, claim, origin: "unfixed" });

export function readInOrder(stored: readonly StoredCheck[]): Check[] {
  const read: Check[] = [];
  let base: ReviewedCheck | null = null;
  for (const check of stored) {
    const { review, verdict } = check;
    const legacy = review.state === "missed" && verdict.state === "returned" && verdict.triage.length === 0;
    const list = legacy ? [] : triageList(review, base === null ? { kind: "first" } : { kind: "after", blocking: blockingOf(base) });
    const joined: Check = { ...check, verdict: withReview(verdict, list) };
    read.push(joined);
    if (isReviewed(joined)) base = joined;
  }
  return read;
}

const isReviewed = (check: Check): check is ReviewedCheck => check.subject.kind === "handoff" && check.review.state === "reported" && check.verdict.state === "returned";

const blockingOf = (base: ReviewedCheck): Triaged[] => heldFindings(base.verdict).failing;

function knownOf(reviewed: readonly ReviewedCheck[], blocking: readonly Triaged[]): Triaged[] {
  const seen = new Set(blocking.map(findingKey));
  return reviewed.flatMap(({ verdict }) =>
    verdict.triage.filter((finding) => {
      const key = findingKey(finding);
      if (!holds(finding) || seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  );
}

export const findingKey = ({ file, line, claim }: ReviewFinding): string => JSON.stringify([file, line, claim]);
