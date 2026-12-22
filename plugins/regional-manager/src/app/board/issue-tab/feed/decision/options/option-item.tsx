import { useId, useRef } from "react";
import type { Option } from "../../../../../../model/decision.ts";
import { handFocusTo } from "../../../../../ui/focus-hand-off.ts";
import { Unfold } from "../../../../../ui/motion/unfold.tsx";
import { TabMarkdown } from "../../../../../ui/tab-markdown/tab-markdown.tsx";
import { shortTime } from "../../../../../ui/time.ts";
import { DiscloseGlyph } from "../../../detail/disclose-glyph.tsx";
import { When } from "../../byline.tsx";
import { ResultGlyph } from "../../round/result-glyph.tsx";

export type Chosen = { index: number; at: number };

type Asked = { kind: "asking"; number: number; recommended: boolean; busy: boolean; sending: boolean; answer(): void } | { kind: "settled"; chosen: Chosen | null };

type OptionItemProps = { option: Option; open: boolean; toggle(): void; asked: Asked };

export const handFocusToCard = handFocusTo((leaving) => leaving.closest<HTMLElement>(".rmi-decision"));

export function OptionItem({ option, open, toggle, asked }: OptionItemProps) {
  const detailsId = useId();
  const item = useRef<HTMLLIElement>(null);
  const details = option.details === null ? null : { id: detailsId, open, toggle };
  return (
    <li ref={item} className="rmi-q-item" data-open={open || undefined} data-chosen={(asked.kind === "settled" && asked.chosen !== null) || undefined}>
      {asked.kind === "asking" ? <AskingRow label={option.label} asked={asked} /> : <SettledRow label={option.label} chosen={asked.chosen} details={details} />}
      {asked.kind === "asking" && details !== null && <DetailsToggle label={option.label} details={details} />}
      {option.details !== null && (
        <Unfold open={open} id={detailsId} onShutAroundFocus={() => item.current?.querySelector<HTMLElement>(":scope > .rmi-q-row")?.focus()}>
          <div className="rmi-q-details">
            <TabMarkdown text={option.details} />
          </div>
        </Unfold>
      )}
    </li>
  );
}

type Details = { id: string; open: boolean; toggle(): void } | null;

type AskingRowProps = { label: string; asked: Extract<Asked, { kind: "asking" }> };

function AskingRow({ label, asked }: AskingRowProps) {
  const { number, recommended, busy, sending, answer } = asked;
  return (
    <button ref={handFocusToCard} type="button" className="rmi-q-row" aria-keyshortcuts={String(number)} aria-disabled={busy} data-sending={sending || undefined} onClick={answer}>
      <NumberKey number={number} sending={sending} />
      <span className="rmi-q-label">{label}</span>
      {sending ? <Sending /> : recommended && <span className="rmi-q-tag">Recommended</span>}
    </button>
  );
}

function DetailsToggle({ label, details }: { label: string; details: NonNullable<Details> }) {
  return (
    <button ref={handFocusToCard} type="button" className="rmi-q-chevron" aria-label={`Show details for ${label}`} aria-expanded={details.open} aria-controls={details.id} onClick={details.toggle}>
      <DiscloseGlyph />
    </button>
  );
}

function SettledRow({ label, chosen, details }: { label: string; chosen: Chosen | null; details: Details }) {
  const content = (
    <>
      <span className="rmi-q-key">{chosen !== null && <ResultGlyph result="pass" />}</span>
      <span className="rmi-q-label">{label}</span>
      {chosen !== null && (
        <span className="sr-only">
          , your answer, <When at={chosen.at} />
        </span>
      )}
    </>
  );
  const title = chosen === null ? undefined : `Your answer, ${shortTime(chosen.at)}`;
  if (details === null) {
    return (
      <div className="rmi-q-row" title={title}>
        {content}
      </div>
    );
  }
  return (
    <button type="button" className="rmi-q-row" title={title} aria-expanded={details.open} aria-controls={details.id} onClick={details.toggle}>
      {content}
      <DiscloseGlyph />
    </button>
  );
}

export function NumberKey({ number, sending }: { number: number; sending: boolean }) {
  return (
    <span className="rmi-q-key" aria-hidden>
      {sending ? <span className="rmi-q-spin motion-safe:animate-spin" /> : number}
    </span>
  );
}

export const Sending = () => (
  <span role="status" className="rmi-q-side">
    Sending…
  </span>
);
