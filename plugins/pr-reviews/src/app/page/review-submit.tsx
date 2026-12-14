// Review: the header's control, on every tab, for submitting the reader's review of the PR. With
// a pending review (GitHub's, or GitLab's drafts) it is Finish review, counting the review's pending
// comments, and its popover submits the review or discards it. With none, a reader who didn't write
// the PR can still review it at once, with no comments; its author comments on the conversation
// instead. The popover submits in the ways the reader's forge allows them (the comments read's
// viewer): as a comment, an approval of the head the page shows, or a request for changes, with a
// body, optional unless GitHub needs one. A refusal shows in the popover beside the body, which
// stays. Once the forge has the review the control says so: until the comments read no longer has
// it pending, or a moment for a review that never was. What the reader wrote is never erased: a
// summary the forge may have posted leaves the box, so no retry sends it twice, and waits beside it
// for the reader to put back, copy or dismiss.
import { useCallback, useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { experimental_copyToClipboard as copyToClipboard, experimental_Icon as Icon, experimental_PluginRpcCallError as RpcCallError } from "@get-bb/plugin-sdk/app";
import type { PrWriteKey } from "../../contract.ts";
import { GITHUB_BODY_LIMIT } from "../../comments/comment-schema.ts";
import { REVIEW_TAKEN, type ReviewEvent, type ReviewSubmitted } from "../../comments/review-schema.ts";
import { parseRepo, type ForgeName, type Repo } from "../../forge/repo.ts";
import { wordsFor, type ForgeWords } from "../../forge/words.ts";
import type { PrComments } from "../../comments/timeline-schema.ts";
import { PENDING_TONE } from "../comments/comment-view.tsx";
import { isBlank } from "../diff/line-selection.ts";
import { useLifetime } from "../lifetime.ts";
import { useComments, useDiscardReview, useSubmitReview, type PrTarget } from "../queries.ts";
import { Button } from "../ui/button.tsx";
import { useFocusHandOff } from "../ui/focus-hand-off.ts";
import { useHoldEscape } from "../ui/hold-escape.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { bodyRequired, choiceNow, reviewEventOptions, type Choice } from "./review-events.ts";

/**
 * `headSha`: the head the page shows, which an approval is of. `focusAfter`: where focus goes when
 * the control leaves while holding it, as it does once the review is in.
 */
type ReviewSubmitProps = { target: PrTarget; repo: Repo; headSha: string; focusAfter: RefObject<HTMLElement | null> };

/** A review the forge has taken: the pending review submitted or discarded, or a new one (null) submitted. */
type Done = { reviewId: string | null; outcome: "submitted" | "discarded" };

/** How long the word that a new review went stays, with no pending review for the read to drop. */
const NEW_REVIEW_DONE_MS = 2500;

/** A summary the forge may have posted, out of the box: its text, and a key of its own. */
type Held = { key: number; text: string };

export function ReviewSubmit({ target, repo, headSha, focusAfter }: ReviewSubmitProps) {
  const comments = useComments(target);
  const [done, setDone] = useState<Done | null>(null);
  // why the box and held summaries here, not in the form: the form goes while the control says a
  // review went, and what the reader wrote must outlive it.
  const [body, setBody] = useState("");
  const [held, setHeld] = useState<readonly Held[]>([]);
  // What the reader wrote outlives the popover, which a click outside closes, and the form: Esc must
  // not leave the PR with it.
  useHoldEscape(!isBlank(body) || held.length > 0);
  // The open popover's panel, portaled outside the control, so outside `control` below.
  const panel = useRef<HTMLDivElement>(null);
  // why a ref callback: React runs its cleanup before it removes the control, while focus is still
  // in it, and before it detaches the panel inside it, which goes with it. The title is gone
  // already when the whole page leaves, and focus with it.
  const handOff = useCallback(
    (control: HTMLElement | null) => {
      if (control === null) return;
      return () => {
        const focused = document.activeElement;
        if (control.contains(focused) || panel.current?.contains(focused)) focusAfter.current?.focus();
      };
    },
    [focusAfter],
  );
  useEffect(() => {
    if (done?.reviewId !== null) return;
    const timer = setTimeout(() => setDone(null), NEW_REVIEW_DONE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  // Once a read no longer has the review the forge took, the word that it went retires, so it can
  // never stand for a later review.
  const readReviewId = comments.data?.viewer.pendingReviewId;
  useEffect(() => {
    if (done !== null && done.reviewId !== null && readReviewId !== undefined && readReviewId !== done.reviewId) setDone(null);
  }, [done, readReviewId]);
  const read = comments.data;
  if (read === undefined) return null;
  const { pendingReviewId, author, events } = read.viewer;
  // The read still has the review the forge took: say so until the next read drops it.
  if (done?.reviewId === pendingReviewId) {
    return (
      <p role="status" className="flex h-7 items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
        <Icon name="Check" className="size-3.5 text-success-foreground" aria-hidden />
        {done.outcome === "submitted" ? "Review submitted" : "Review discarded"}
      </p>
    );
  }
  const pending = pendingCountOf(read);
  const onDone = (outcome: Done["outcome"]) => {
    focusAfter.current!.focus();
    setDone({ reviewId: pendingReviewId, outcome });
  };
  return (
    <SubmitPopover
      target={{ ...target, repo }}
      words={wordsFor(repo)}
      approvalPinsHead={APPROVAL_PINS_HEAD[parseRepo(repo).forge]}
      summarySentAlone={SUMMARY_SENT_ALONE[parseRepo(repo).forge]}
      headSha={headSha}
      reviewId={pendingReviewId}
      author={author}
      events={events}
      pending={pending}
      body={body}
      setBody={setBody}
      held={held}
      setHeld={setHeld}
      readAgain={comments.refetch}
      readFailed={comments.error !== null}
      control={handOff}
      panel={panel}
      onDone={onDone}
    />
  );
}

// GitLab approves the head an approval names, so an approval stands for the head the reader chose it
// at; GitHub approves the PR as it is.
const APPROVAL_PINS_HEAD = { github: false, gitlab: true } as const satisfies Record<ForgeName, boolean>;

// GitLab can post the summary without the rest of the review (a summarySent answer), a note of its
// own whatever review it went with; GitHub takes a review whole.
const SUMMARY_SENT_ALONE = { github: false, gitlab: true } as const satisfies Record<ForgeName, boolean>;

/**
 * `approvalPinsHead`: Approve is of the head it was chosen at, and a new head needs it chosen again.
 * `summarySentAlone`: a submission can post the summary without the rest of the review, so the box
 * is the reader's note whatever the review, and outlives a review discarded or replaced.
 * `body`: the box, which outlives the form.
 * `author`: the reader wrote the PR, so with no pending review they have nothing to submit.
 * `held`: summaries the forge may have posted, which the reader hasn't put back or dismissed.
 * `readAgain`: reads the PR's comments again, resolving once the read is in or has failed.
 * `readFailed`: the last read of the PR's comments failed, so the one shown is an older one.
 * `control`: takes the control's element. `panel`: takes the open popover's panel.
 */
type SubmitPopoverProps = {
  target: PrWriteKey;
  words: ForgeWords;
  approvalPinsHead: boolean;
  summarySentAlone: boolean;
  headSha: string;
  reviewId: string | null;
  author: boolean;
  events: readonly ReviewEvent[];
  pending: number;
  body: string;
  setBody: Dispatch<SetStateAction<string>>;
  held: readonly Held[];
  setHeld: Dispatch<SetStateAction<readonly Held[]>>;
  readAgain(): Promise<void>;
  readFailed: boolean;
  control: (element: HTMLElement | null) => void;
  panel: RefObject<HTMLDivElement | null>;
  onDone(outcome: Done["outcome"]): void;
};

// The body, the chosen event and a failure stay while the popover closes and opens again, and while
// a pending review's comments change. A review pending where none was, or none after one went, is
// another review, so the form starts afresh, closed, refusal or not, unless the reader's own
// submission answered with a caveat that still holds (caveatAt): the form stays as it is, the caveat
// shown whatever the choice, for the PR's author too. Once the drafts move on from what the
// submission left, by a discard elsewhere or a refresh that finds them gone, the caveat goes. Where
// the forge posts a summary on its own (GitLab), the body is the reader's note whatever the review,
// so starting afresh keeps it, as a discard does: bb never erases what the reader typed. A caveat's answer means the
// forge has the summary, or may have, so it leaves the box for `held`, where only the reader puts it
// back; where the forge can take the summary alone, the body is read-only while a submission is under
// way, so what leaves the box is what was sent. A choice the
// reader's forge no longer allows, or an approval of a head since replaced, is no choice: they choose
// again from the options, shown then even when one is left. A discard confirmed is of the pending
// review it was asked about: once the comments read has another, the reader asks again. A reply that
// lands after the control has gone changes nothing.
function SubmitPopover({ target, words, approvalPinsHead, summarySentAlone, headSha, reviewId, author, events, pending, body, setBody, held, setHeld, readAgain, readFailed, control, panel, onDone }: SubmitPopoverProps) {
  const [open, setOpen] = useState(false);
  const [chosen, choose] = useState<Choice>({ event: "COMMENT", at: headSha });
  const [failure, setFailure] = useState<string | null>(null);
  // What the reader's last submission's answer says of a review the forge took, or may have, but not all of.
  const [caveat, setCaveat] = useState<Caveat | null>(null);
  // The reader's own write is under way, from the click until its answer is in the form.
  const [writing, setWriting] = useState(false);
  // why state set while rendering: the form must start afresh in the same render that shows the
  // other review, or Submit could send the old body and choice as that review. why not while a write
  // is under way: the comments read can land before its answer, and only the answer says whether the
  // review that went is the one the reader's submission took.
  const [formPending, setFormPending] = useState(reviewId !== null);
  const caveatNow = caveatAt(caveat, reviewId, readFailed);
  if (caveatNow !== caveat) setCaveat(caveatNow);
  if (formPending !== (reviewId !== null) && !writing) {
    setFormPending(reviewId !== null);
    if (caveatNow === null) {
      setOpen(false);
      if (!summarySentAlone) setBody("");
      choose({ event: "COMMENT", at: headSha });
      setFailure(null);
    }
  }
  const now = choiceNow(chosen, events, headSha, approvalPinsHead);
  const event = "event" in now ? now.event : null;
  const choiceLost = "lost" in now ? now.lost : null;
  // The pending review the reader asked to discard, or null.
  const [discardAsked, askDiscard] = useState<string | null>(null);
  const confirmingDiscard = discardAsked !== null && discardAsked === reviewId;
  const submit = useSubmitReview();
  const discard = useDiscardReview();
  const life = useLifetime();
  const ids = { body: useId(), error: useId(), caveat: useId() };
  const box = useRef<HTMLTextAreaElement>(null);
  // Focus stays on the footer's buttons as Discard review turns into its confirmation and back.
  const toConfirm = useFocusHandOff();
  const toAsk = useFocusHandOff();
  const sending = submit.isPending || discard.isPending;
  const tooLong = body.length > GITHUB_BODY_LIMIT;
  const finishing = reviewId !== null;
  const required = event !== null && bodyRequired(event, finishing);
  const needsBody = required && isBlank(body);
  const options = reviewEventOptions(events);
  const title = finishing ? "Finish your review" : `Review this ${words.item}`;
  const bodyName = finishing ? "summary" : "comment";

  // `typed`: the box as the reader typed the summary the write sends, "" for none.
  const run = (send: () => Promise<ReviewSubmitted>, outcome: Done["outcome"], typed: string) => {
    if (sending) return;
    setFailure(null);
    setCaveat(null);
    setWriting(true);
    void send().then(
      life.bind((submitted: ReviewSubmitted) => {
        setWriting(false);
        if (submitted.kind === "taken") {
          // A submission took the box, and on GitHub a review discarded takes it with it; on GitLab the
          // box is the reader's note, which a discard of their drafts leaves.
          if (outcome === "submitted" || !summarySentAlone) setBody("");
          return onDone(outcome);
        }
        const answered: Caveat = { text: submitted.caveat, left: submitted.left, read: "awaiting" };
        setCaveat(answered);
        // why a read of its own: a read that lands after the answer may still be one from before it.
        void readAgain().then(life.bind(() => setCaveat((current) => (current === answered ? { ...answered, read: "landed" } : current))));
        // why out of the box: the forge has the summary, or may have, so sending the form again must
        // not post it twice. The box was read-only while the submission was under way, so it holds
        // only what was sent, which waits in `held`, as the reader typed it, for the reader.
        setBody("");
        if (!isBlank(typed)) setHeld((current) => [...current, { key: nextHeldKey++, text: typed }]);
      }),
      life.bind((error: unknown) => {
        setWriting(false);
        setFailure(RpcCallError.from(error).message);
      }),
    );
  };
  const onSubmit = () => {
    if (tooLong || needsBody || event === null) return;
    run(() => submit.mutate({ ...target, reviewId, event, body: body.trim(), headSha: chosen.at }), "submitted", body);
  };
  const onDiscard = (reviewId: string) =>
    run(
      async () => {
        await discard.mutate({ ...target, reviewId });
        return REVIEW_TAKEN;
      },
      "discarded",
      "",
    );
  // Focus goes to the box, as the held summary's buttons go with it.
  const release = (entry: Held) => {
    setHeld((current) => current.filter((candidate) => candidate !== entry));
    box.current!.focus();
  };
  // why not while sending: the answer clears the box, and would take what was put back with it.
  const putBack = (entry: Held) => {
    if (sending) return;
    setBody((current) => (isBlank(current) ? entry.text : `${current}\n\n${entry.text}`));
    release(entry);
  };
  const submitButton = (
    <Button variant="default" size="sm" aria-disabled={sending || tooLong || needsBody || event === null} onClick={onSubmit}>
      {submit.isPending ? "Submitting…" : "Submit review"}
    </Button>
  );

  // The PR's author has nothing to submit with no pending review, unless the form holds their own
  // write: one under way, its refusal or caveat, a summary it took out of the box, or text in the box.
  if (reviewId === null && author && !writing && failure === null && caveatNow === null && held.length === 0 && isBlank(body)) return null;
  const invalid = failure !== null || tooLong || choiceLost !== null;
  return (
    <div ref={control}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          askDiscard(null);
        }}
      >
        <PopoverTrigger asChild>
          {reviewId === null ? (
            <Button variant="ghost" size="toolbar">
              Review
            </Button>
          ) : (
            <Button variant="ghost" size="toolbar" aria-label={`Finish review, ${pending} pending ${pending === 1 ? "comment" : "comments"}`}>
              Finish review
              {pending > 0 && <span className={`min-w-4 rounded-full px-1 text-center text-[11px] leading-4 tabular-nums ${PENDING_TONE}`}>{pending}</span>}
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent label={title} width="w-[22rem]">
          <div
            ref={panel}
            className="grid gap-2.5 p-1"
            onKeyDown={(keyEvent) => {
              if (keyEvent.key !== "Enter" || !(keyEvent.metaKey || keyEvent.ctrlKey)) return;
              keyEvent.preventDefault();
              // The shortcut is Submit review's, so it does nothing while the discard confirmation hides that button.
              if (!confirmingDiscard) onSubmit();
            }}
          >
            <p className="text-[13px] font-semibold">{title}</p>
            <label htmlFor={ids.body} className="sr-only">
              {finishing ? "Summary" : "Comment"}
            </label>
            <textarea
              ref={box}
              id={ids.body}
              rows={3}
              value={body}
              readOnly={summarySentAlone && submit.isPending}
              onChange={(change) => setBody(change.target.value)}
              placeholder={placeholderOf(finishing, required)}
              aria-describedby={[caveatNow === null ? null : ids.caveat, invalid ? ids.error : null].filter((id) => id !== null).join(" ") || undefined}
              className="block max-h-48 min-h-[78px] w-full resize-y rounded-md bg-background px-2.5 py-2 text-[13px] leading-5 text-foreground inset-ring inset-ring-input outline-none placeholder:text-subtle-foreground focus-visible:inset-ring-ring"
            />
            {(options.length > 1 || event === null) && (
              <fieldset className="grid gap-0.5">
                <legend className="sr-only">Submit as</legend>
                {options.map((option) => (
                  <label
                    key={option.event}
                    className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 transition-colors duration-150 ease-out hover:bg-state-hover hover:duration-0 has-checked:bg-state-active"
                  >
                    <input type="radio" name="event" value={option.event} checked={event === option.event} onChange={() => choose({ event: option.event, at: headSha })} className="mt-[3px] accent-foreground" />
                    <span className="grid">
                      <span className="text-[13px] leading-5 font-medium">{option.label}</span>
                      <span className="text-xs leading-[18px] text-muted-foreground">{option.description}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {caveatNow !== null && <FormAlert id={ids.caveat}>{caveatNow.text}</FormAlert>}
            {held.map((entry) => (
              <HeldSummary key={entry.key} text={entry.text} sending={sending} onPutBack={() => putBack(entry)} onDismiss={() => release(entry)} />
            ))}
            {invalid && (
              <FormAlert id={ids.error}>
                {tooLong ? `The ${bodyName} is ${body.length.toLocaleString("en")} characters, and it can have at most ${GITHUB_BODY_LIMIT.toLocaleString("en")}.` : (choiceLost ?? failure)}
              </FormAlert>
            )}
            {/* why Discard on the left, away from Submit: the two must never be one slip apart. Keyed:
                each footer is its own element, so React lets go of one, focus still in it, before
                it removes it (focus-hand-off.ts). A new review has nothing to discard. */}
            {reviewId === null ? (
              <div className="flex justify-end">{submitButton}</div>
            ) : confirmingDiscard ? (
              <div key="confirm" ref={toAsk.from} className="flex items-center gap-1.5">
                <p className="mr-auto text-xs text-foreground">{discardQuestion(pending)}</p>
                <Button ref={toConfirm.to} variant="ghost" size="sm" onClick={() => askDiscard(null)}>
                  Keep
                </Button>
                <Button variant="destructive" size="sm" aria-disabled={sending} onClick={() => onDiscard(reviewId)}>
                  {discard.isPending ? "Discarding…" : "Discard"}
                </Button>
              </div>
            ) : (
              <div key="ask" ref={toConfirm.from} className="flex items-center justify-between gap-1.5">
                <Button ref={toAsk.to} variant="ghost" size="sm" aria-disabled={sending} onClick={() => askDiscard(reviewId)}>
                  Discard review
                </Button>
                {submitButton}
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * What the reader's last submission's answer says of a review the forge took, or may have, but not
 * all of: `text`, and `left`, each pending review it may have left (reviewSubmittedSchema). `read`:
 * the form's own read after the answer is `awaiting`, has `landed` (failed or not), or a read that
 * succeeded since has `settled` `left` to the one review it showed.
 */
type Caveat = { text: string; left: readonly (string | null)[]; read: "awaiting" | "landed" | "settled" };

/**
 * `caveat` as the read showing `reviewId` leaves it, `readFailed` when the last read failed. Until
 * the form's own read after the answer is in, a read may be from before it, so the caveat holds
 * whatever it shows; a failed read leaves the one before it, so the caveat holds until a read
 * succeeds, as a Refresh. That read settles which review the submission left, of all it may have;
 * from then on the caveat holds while the read shows that one, and goes once the drafts move on.
 * Pure.
 */
function caveatAt(caveat: Caveat | null, reviewId: string | null, readFailed: boolean): Caveat | null {
  if (caveat === null || caveat.read === "awaiting" || (caveat.read === "landed" && readFailed)) return caveat;
  if (!caveat.left.includes(reviewId)) return null;
  return caveat.read === "landed" ? { ...caveat, left: [reviewId], read: "settled" } : caveat;
}

let nextHeldKey = 0;

/**
 * A summary the forge may have posted, out of the box so no retry sends it again: the reader puts it
 * back in the box (not while a submission is under way, whose answer clears the box), copies it, or
 * dismisses it.
 */
function HeldSummary({ text, sending, onPutBack, onDismiss }: { text: string; sending: boolean; onPutBack(): void; onDismiss(): void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const life = useLifetime();
  const copy = () => void copyToClipboard({ text }).then(life.bind(setCopied));
  return (
    <section aria-label="What you wrote" className="grid gap-1 rounded-md bg-muted px-2.5 py-2">
      <p className="text-xs text-muted-foreground">What you wrote may have been posted:</p>
      <blockquote className="max-h-24 overflow-y-auto text-[13px] leading-5 break-words whitespace-pre-wrap text-foreground">{text}</blockquote>
      <div className="-mr-1.5 -mb-1 flex justify-end gap-0.5">
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          Dismiss
        </Button>
        <Button variant="ghost" size="sm" onClick={copy}>
          {copied === null ? "Copy" : copied ? "Copied" : "Couldn't copy"}
        </Button>
        <Button variant="ghost" size="sm" aria-disabled={sending} onClick={onPutBack}>
          Put back
        </Button>
      </div>
    </section>
  );
}

/** A line in the form on what went wrong, which the body names as describing it. */
function FormAlert({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 text-xs text-destructive-text">
      <Icon name="AlertCircle" className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

// Every comment in the pending review: in the threads, and, on GitLab, a draft on the conversation.
function pendingCountOf({ threads, timeline }: PrComments): number {
  const conversation = timeline.flatMap((item) => (item.kind === "comment" ? [item.comment] : []));
  return [...threads.flatMap((thread) => thread.comments), ...conversation].filter((comment) => comment.pending).length;
}

// A pending review's body sums up its comments; a new review's is the review.
function placeholderOf(finishing: boolean, required: boolean): string {
  if (finishing) return "Leave a summary (optional)";
  return required ? "Leave a comment" : "Leave a comment (optional)";
}

// A review can be pending with no comments, as one GitHub started for a comment it couldn't place.
function discardQuestion(pending: number): string {
  if (pending === 0) return "Discard your pending review?";
  return pending === 1 ? "Discard your pending comment?" : `Discard all ${pending} pending comments?`;
}
