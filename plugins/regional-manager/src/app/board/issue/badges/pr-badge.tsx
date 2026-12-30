import "./badges.css";
import type { ReactNode } from "react";
import { FORGE, prRef, type PrBadgeFacts } from "../../../../model/verdict/pr.ts";

type BadgeState = "open" | "draft" | "merged" | "closed";

const CI_NAME: Record<PrBadgeFacts["ci"], string | null> = { none: null, pending: "CI running", pass: "CI passing", fail: "CI failing", blocked: "CI blocked on a manual job" };

export function PrBadge({ pr, titled = true }: { pr: PrBadgeFacts; titled?: boolean }) {
  const state = badgeState(pr);
  const { name, facts } = prBadgeWords(pr);
  const said = `${name} ${facts.join(", ")}`;
  return (
    <a className="rmi-pr" data-state={state} href={pr.url} target="_blank" rel="noreferrer" title={titled ? said : undefined} aria-label={said}>
      {GLYPH[state]}
      <span>{numberOf(pr)}</span>
      {pr.ci !== "none" && <i className="rmi-ci" data-ci={pr.ci} aria-hidden />}
    </a>
  );
}

export function prBadgeWords(pr: PrBadgeFacts): { name: string; facts: string[] } {
  const noun = FORGE[pr.forge].noun;
  const failed = pr.failedChecks.length > 0 ? `failed: ${pr.failedChecks.join(", ")}` : null;
  const facts = [numberOf(pr), badgeState(pr), CI_NAME[pr.ci], failed].filter((part) => part !== null);
  return { name: `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`, facts };
}

const badgeState = (pr: PrBadgeFacts): BadgeState => (pr.state === "open" && pr.draft ? "draft" : pr.state);

const numberOf = (pr: PrBadgeFacts): string => (pr.forge === "gitlab" ? prRef(pr) : String(pr.number));

const GLYPH: Record<BadgeState, ReactNode> = {
  open: <PullRequestGlyph />,
  draft: <DraftGlyph />,
  merged: <MergedGlyph />,
  closed: <ClosedGlyph />,
};

function PullRequestGlyph() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M6 8.5v7M18 15.5V8.25a2 2 0 0 0-2-2h-3.5m2.25-2.25L12.5 6.25l2.25 2.25" />
      <circle cx="6" cy="6.25" r="2.25" />
      <circle cx="6" cy="17.75" r="2.25" />
      <circle cx="18" cy="17.75" r="2.25" />
    </svg>
  );
}

function MergedGlyph() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M6 8.5v7M6 8.5c0 4.5 3.5 7.75 9.75 9.25" />
      <circle cx="6" cy="6.25" r="2.25" />
      <circle cx="6" cy="17.75" r="2.25" />
      <circle cx="18" cy="17.75" r="2.25" />
    </svg>
  );
}

function ClosedGlyph() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M6 8.5v7M18 15.5v-3.25M16 4.25l4 4M20 4.25l-4 4" />
      <circle cx="6" cy="6.25" r="2.25" />
      <circle cx="6" cy="17.75" r="2.25" />
      <circle cx="18" cy="17.75" r="2.25" />
    </svg>
  );
}

function DraftGlyph() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden>
      <path d="M6 7.25v9.5M18 13v3.75" />
      <circle cx="6" cy="5" r="2.25" />
      <circle cx="6" cy="19" r="2.25" />
      <circle cx="18" cy="19" r="2.25" />
      <circle cx="18" cy="5" r="1" fill="currentColor" stroke="none" />
      <circle cx="18" cy="9" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}
