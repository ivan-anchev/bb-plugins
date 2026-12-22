import type { ReactNode } from "react";
import type { IssueRow } from "../../../../contract.ts";
import type { IssueId } from "../../../../model/issue/issue.ts";
import { handFocusTo } from "../../../ui/focus-hand-off.ts";

type Length = "short" | "long";

export type SubIssueToggle = { open: boolean; controls: string; onToggle(): void };

type PillsProps = {
  issue: Pick<IssueRow, "subIssues" | "blockedBy" | "blocks">;
  length: Length;
  toggle: SubIssueToggle | null;
};

export function IssuePills({ issue, length, toggle }: PillsProps) {
  const { subIssues, blockedBy, blocks } = issue;
  return (
    <>
      {blockedBy.length > 0 && (
        <Pill tone="blocked" glyph={<BlockedGlyph />}>
          {length === "short" ? blockedBy.length : <Listed lead="Blocked by" ids={blockedBy} />}
        </Pill>
      )}
      {blocks.length > 0 && (
        <Pill tone="blocking" glyph={<BlockingGlyph />}>
          {length === "short" ? blocks.length : <Listed lead="Blocks" ids={blocks} />}
        </Pill>
      )}
      {subIssues !== null && subIssues.total > 0 && <CountPill count={subIssues} length={length} toggle={toggle} />}
    </>
  );
}

export const hasPills = ({ subIssues, blockedBy, blocks }: PillsProps["issue"]): boolean => (subIssues !== null && subIssues.total > 0) || blockedBy.length > 0 || blocks.length > 0;

type Tone = "count" | "blocked" | "blocking";

type Count = NonNullable<IssueRow["subIssues"]>;

function CountPill({ count: { done, total }, length, toggle }: { count: Count; length: Length; toggle: SubIssueToggle | null }) {
  const glyph = <ProgressRing done={done} total={total} />;
  const words = length === "short" ? `${done}/${total}` : `${done} of ${total} done`;
  if (toggle === null) return <Pill tone="count" glyph={glyph}>{words}</Pill>;
  return (
    <button
      ref={focusRowOnLeave}
      type="button"
      className="rmi-pill"
      data-tone="count"
      aria-label={`Sub-issues, ${done} of ${total} done`}
      aria-expanded={toggle.open}
      aria-controls={toggle.open ? toggle.controls : undefined}
      onClick={toggle.onToggle}
    >
      {glyph}
      <span>{words}</span>
    </button>
  );
}

const focusRowOnLeave = handFocusTo((pill) => pill.closest(".rmi-rowbox")?.querySelector<HTMLElement>(".rmi-row"));

function Pill({ tone, glyph, children }: { tone: Tone; glyph: ReactNode; children: ReactNode }) {
  return (
    <span className="rmi-pill" data-tone={tone} aria-hidden>
      {glyph}
      <span>{children}</span>
    </span>
  );
}

function Listed({ lead, ids }: { lead: string; ids: readonly IssueId[] }) {
  return (
    <>
      {lead} <span className="rmi-pill-ids">{ids.join(", ")}</span>
    </>
  );
}

function ProgressRing({ done, total }: { done: number; total: number }) {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden>
      <circle className="rmi-ring-track" cx={6} cy={6} r={4.5} strokeWidth={2} />
      <circle className="rmi-ring-done" cx={6} cy={6} r={4.5} strokeWidth={2} pathLength={total} strokeDasharray={`${done} ${total}`} transform="rotate(-90 6 6)" />
    </svg>
  );
}

function BlockedGlyph() {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="m5.7 5.7 12.6 12.6" />
    </svg>
  );
}

function BlockingGlyph() {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 12h12M11 7l5 5-5 5M20 5v14" />
    </svg>
  );
}
