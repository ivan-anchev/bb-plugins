// One option of a question in its card: its row, then its details, if it has any, as Markdown that
// opens and closes under it (unfold.tsx). Asked, the row is numbered and presses: with details it
// selects the option and opens them, with Answer at their foot, and Enter on it answers; without, it
// answers at once. Settled, the row is marked ✓ if it was the answer, and with details it opens them
// again, a chevron at its end. Esc closes the open details and puts focus back on the row. The item
// stays as the question settles, so its details close in place; only its row changes.
import { useId, type KeyboardEvent } from "react";
import type { Option } from "../../../../../../model/decision.ts";
import { Button } from "../../../../../ui/button.tsx";
import { handFocusTo } from "../../../../../ui/focus-hand-off.ts";
import { Unfold } from "../../../../../ui/motion/unfold.tsx";
import { TabMarkdown } from "../../../../../ui/tab-markdown/tab-markdown.tsx";
import { shortTime } from "../../../../../ui/time.ts";
import { DiscloseGlyph } from "../../../detail/disclose-glyph.tsx";
import { When } from "../../byline.tsx";
import { ResultGlyph } from "../../round/result-glyph.tsx";

/** The option an answer chose, by its place among the options, and when it was chosen. */
export type Chosen = { index: number; at: number };

/** Asked: the option's number, whether it is the one recommended, whether an answer is on its way and whether it is this one's, and the send. Settled: when it was chosen, null: it wasn't. */
type Asked = { kind: "asking"; number: number; recommended: boolean; busy: boolean; sending: boolean; answer(): void } | { kind: "settled"; chosen: Chosen | null };

/** `open`: its details show; `toggle` opens or closes them. */
type OptionItemProps = { option: Option; open: boolean; toggle(): void; asked: Asked };

// why a module constant: a stable ref runs its cleanup only as what it holds leaves, while focus is still in it.
export const handFocusToCard = handFocusTo((leaving) => leaving.closest<HTMLElement>(".rmi-decision"));

export function OptionItem({ option, open, toggle, asked }: OptionItemProps) {
  const detailsId = useId();
  const details = option.details === null ? null : { id: detailsId, open, toggle };
  return (
    <li className="rmi-q-item" data-open={open || undefined} data-chosen={(asked.kind === "settled" && asked.chosen !== null) || undefined} onKeyDown={open ? closeOnEscape(toggle) : undefined}>
      {asked.kind === "asking" ? <AskingRow label={option.label} asked={asked} details={details} /> : <SettledRow label={option.label} chosen={asked.chosen} details={details} />}
      {option.details !== null && (
        <Unfold open={open} id={detailsId}>
          <div className="rmi-q-details">
            <TabMarkdown text={option.details} />
            {asked.kind === "asking" && (
              <p className="rmi-q-answer">
                {/* why aria-disabled, not disabled: a disabled button drops focus to the page while the answer sends. */}
                <Button ref={handFocusToCard} variant="default" size="xs" aria-disabled={asked.busy} onClick={asked.answer}>
                  Answer
                </Button>
              </p>
            )}
          </div>
        </Unfold>
      )}
    </li>
  );
}

/** A row's details: the id of the part that holds them, whether it is open, and the press that opens or closes it. null: the option has none. */
type Details = { id: string; open: boolean; toggle(): void } | null;

type AskingRowProps = { label: string; asked: Extract<Asked, { kind: "asking" }>; details: Details };

function AskingRow({ label, asked, details }: AskingRowProps) {
  const { number, recommended, busy, sending, answer } = asked;
  return (
    // why aria-disabled, not disabled: a disabled button drops focus to the page while the answer sends.
    <button
      ref={handFocusToCard}
      type="button"
      className="rmi-q-row"
      aria-keyshortcuts={String(number)}
      aria-expanded={details?.open}
      aria-controls={details?.id}
      aria-disabled={busy}
      data-sending={sending || undefined}
      onClick={details === null ? answer : details.toggle}
      onKeyDown={details?.open ? answerOnEnter(answer) : undefined}
    >
      <NumberKey number={number} sending={sending} />
      <span className="rmi-q-label">{label}</span>
      {sending ? <Sending /> : recommended && <span className="rmi-q-tag">Recommended</span>}
    </button>
  );
}

/** A settled row: the one chosen (null: not it) marked ✓, with when on hover and in its name; with details, a press opens them. */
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

/** An asked row's number, or a spinner while its answer sends. */
export function NumberKey({ number, sending }: { number: number; sending: boolean }) {
  return (
    <span className="rmi-q-key" aria-hidden>
      {/* why motion-safe: under Reduce motion the ring stands still, and the row's Sending… says it. */}
      {sending ? <span className="rmi-q-spin motion-safe:animate-spin" /> : number}
    </span>
  );
}

export const Sending = () => (
  <span role="status" className="rmi-q-side">
    Sending…
  </span>
);

/** Enter on a selected row answers with it, where a plain press would close it. */
const answerOnEnter = (answer: () => void) => (event: KeyboardEvent<HTMLButtonElement>) => {
  if (event.key !== "Enter" || event.repeat) return;
  event.preventDefault();
  answer();
};

/** Esc in an open item closes it, and focus goes back to its row, as nothing it held stays reachable. */
const closeOnEscape = (toggle: () => void) => (event: KeyboardEvent<HTMLLIElement>) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  // why: bb's own Esc must not take a key that closed the details.
  event.stopPropagation();
  event.currentTarget.querySelector<HTMLElement>(":scope > .rmi-q-row")?.focus();
  toggle();
};
