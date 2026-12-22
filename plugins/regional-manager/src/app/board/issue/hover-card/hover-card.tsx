import "./hover-card.css";
import { useCallback, useEffect, useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import type { IssueRow as Row } from "../../../../contract.ts";
import type { IssueId } from "../../../../model/issue/issue.ts";
import { STATUS_LABELS } from "../../../../model/issue/status.ts";
import { FadingText } from "../row/fading-text.tsx";
import { hasPills, IssuePills } from "../row/pills.tsx";
import { Rails, type RailShape } from "../row/rails.tsx";
import { IssueGlyph } from "../status-glyph.tsx";
import type { CardPresence } from "./card-intent.ts";
import { useRowPlacement, type FloatingPlacement, type Side } from "./placement.ts";

export type HoverCardProps = {
  issue: Row;
  issues: readonly Row[];
  presence: CardPresence;
  failure?: string;
};

export function HoverCard(props: HoverCardProps) {
  const { ref, placement } = useRowPlacement();
  const attach = useCallback((element: HTMLDivElement | null) => void (ref.current = element), [ref]);
  return <Card {...props} attach={attach} place={{ kind: "row", placement }} className="rmi-card" trigger={rowOf} />;
}

type CardProps = HoverCardProps & {
  attach(element: HTMLDivElement | null): void;
  place: { kind: "row"; placement: Side } | { kind: "floating"; placement: FloatingPlacement; body: RefObject<HTMLDivElement | null> };
  className: string;
  trigger(card: HTMLElement): HTMLElement | null;
};

export function Card({ issue, issues, presence, failure, attach, place, className, trigger }: CardProps) {
  const { placement } = place;
  useEscapeCloses(presence.close);
  useEffect(() => presence.mounted(), [presence]);
  const own = useRef<HTMLDivElement>(null);
  const cardRef = useCallback(
    (element: HTMLDivElement | null) => {
      own.current = element;
      attach(element);
      return element === null ? undefined : () => handBack(element, trigger);
    },
    [attach, trigger],
  );
  const pick = (ids: readonly IssueId[]) => issues.filter(({ id }) => ids.includes(id));
  const capped = placement.cap !== null;
  useLayoutEffect(() => {
    const element = own.current;
    if (!capped && element !== null) handBack(element, trigger);
  }, [capped, trigger]);
  return (
    <div ref={cardRef} className={className} data-side={placement.side} style={{ ...(place.kind === "floating" ? place.placement.at : {}), ...capStyle(placement) }} aria-hidden={!capped || undefined}>
      <div ref={place.kind === "floating" ? place.body : undefined} className="rmi-card-body" tabIndex={capped ? 0 : undefined} role={capped ? "region" : undefined} aria-label={capped ? `Details of ${issue.id}` : undefined}>
        <p className="rmi-card-title">{issue.title}</p>
        <p className="rmi-card-when">
          {STATUS_LABELS[issue.status]}
          {issue.agent !== null && ` · ${issue.agent.id}`}
          {issue.jira !== null && ` · ${issue.jira.key}`}
        </p>
        {issue.needsYou === null ? (
          issue.headline !== null && <p className="rmi-card-headline">{issue.headline}</p>
        ) : (
          <div className="rmi-card-ask">
            <p className="rmi-card-asks">Needs you</p>
            <p className="rmi-card-headline">{issue.needsYou}</p>
          </div>
        )}
        {hasPills(issue) && (
          <div className="rmi-card-facts">
            <IssuePills issue={issue} length="long" toggle={null} />
          </div>
        )}
        <SubIssues rows={issues.filter(({ parentId }) => parentId === issue.id)} />
        <Related title="Blocked by" rows={pick(issue.blockedBy)} />
        <Related title="Blocks" rows={pick(issue.blocks)} />
        {failure !== undefined && <p className="rmi-card-failure">Couldn&apos;t refresh: {failure}</p>}
      </div>
    </div>
  );
}

function handBack(card: HTMLElement, trigger: (card: HTMLElement) => HTMLElement | null): void {
  if (card.contains(document.activeElement)) trigger(card)?.focus({ preventScroll: true });
}

function useEscapeCloses(onClose: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
}

const rowOf = (card: HTMLElement): HTMLElement | null => card.closest(".rmi-rowbox")?.querySelector<HTMLElement>(".rmi-row") ?? null;

export const capStyle = ({ cap }: Side): CSSProperties & Partial<Record<"--rmi-card-cap", string>> => (cap === null ? {} : { "--rmi-card-cap": `${cap}px` });

function SubIssues({ rows }: { rows: readonly Row[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="rmi-card-section">
      <p className="rmi-card-section-title">Sub-issues</p>
      <ul className="rmi-card-tree">
        {rows.map((row, i) => (
          <li key={row.id}>
            <Rails shape={CARD_RAILS} reach={i === 0 ? HEADING_REACH : 0} last={i === rows.length - 1} />
            <Line row={row} />
          </li>
        ))}
      </ul>
    </div>
  );
}

const CARD_RAILS: RailShape = { line: 22, trunk: 4.5, tip: 14 };
const HEADING_REACH = 2;

function Related({ title, rows }: { title: string; rows: readonly Row[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="rmi-card-section">
      <p className="rmi-card-section-title">{title}</p>
      {rows.map((row) => (
        <Line key={row.id} row={row} />
      ))}
    </div>
  );
}

function Line({ row }: { row: Row }) {
  return (
    <div className="rmi-card-line">
      <IssueGlyph issue={row} />
      <span className="rmi-card-id">{row.id}</span>
      <FadingText text={row.title} />
    </div>
  );
}
