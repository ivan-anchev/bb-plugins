// What the comment box can send as: which of its forge's actions the reader has, posting at once
// (Comment or Reply) or adding to their pending review, which the forge publishes only when they
// submit it; the Send as modes those make, with Ask; the one the box sends with; and the words
// each mode puts in the box and its menu. Pure.
import type { ViewerReview } from "../../comments/review-schema.ts";
import type { ForgeName } from "../../forge/repo.ts";
import type { ForgeWords } from "../../forge/words.ts";
import type { Action } from "./box-problems.ts";

export type Subject = "lines" | "reply" | "conversation";

/**
 * `publish`: Comment or Reply alone. `both`: comment at once, or add to the pending review
 * `reviewId`, or start one (null). `review`: with a pending review open on GitHub, Review alone,
 * into `reviewId`: GitHub refuses a comment or reply on its own then, as GitHub.com offers only the
 * review.
 */
export type BoxActions = { kind: "publish" } | { kind: "both"; reviewId: string | null } | { kind: "review"; reviewId: string };

/**
 * `viewer`: the reader's review, from the comments read; undefined until it is read, when the box
 * posts as it always has. `atHead`: the box's lines are on the PR's latest commit, where a review
 * comment goes. A reviewer on lines can start a review. With one pending, lines and replies join it,
 * whoever the reader is; GitHub then holds back a comment on its own, while GitLab posts one beside
 * the reader's drafts, as its own page does.
 */
export function boxActionsOf(subject: Subject, viewer: ViewerReview | undefined, atHead: boolean, forge: ForgeName): BoxActions {
  if (subject === "conversation" || viewer === undefined) return { kind: "publish" };
  const { pendingReviewId: reviewId } = viewer;
  if (reviewId !== null) return HOLDS_COMMENTS_WHILE_PENDING[forge] ? { kind: "review", reviewId } : { kind: "both", reviewId };
  return subject === "lines" && !viewer.author && atHead ? { kind: "both", reviewId: null } : { kind: "publish" };
}

const HOLDS_COMMENTS_WHILE_PENDING = { github: true, gitlab: false } as const satisfies Record<ForgeName, boolean>;

/** The pending review a Review joins, or null when it starts one or there is none. */
const pendingOf = (actions: BoxActions): string | null => (actions.kind === "publish" ? null : actions.reviewId);

/** A Send as option: what it sends as, and why it can't now (said in its menu), or null when it can. */
export type SendOption = { mode: Action; reason: string | null };

/**
 * The box's Send as options, in order. Lines and threads: Ask, which needs the agent review's thread
 * (`hasThread`); Comment, which GitHub holds back while a review is pending; and Review, while
 * the reader has one or can start one, which takes lines only at the PR's head (`atHead`). The
 * conversation: Comment alone, since GitHub can't hold a conversation comment in a review and
 * the agent review is about the code.
 */
export function sendOptionsOf(subject: Subject, actions: BoxActions, hasThread: boolean, atHead: boolean, words: ForgeWords): SendOption[] {
  const comment = can("comment");
  if (subject === "conversation") return [comment];
  const ask = hasThread ? can("ask") : cant("ask", "Start an agent review to ask about these lines.");
  const review = atHead ? can("review") : cant("review", `Your review takes comments on the ${words.short}'s latest commit only. Refresh, then comment from the Changes tab.`);
  switch (actions.kind) {
    case "publish":
      return [ask, comment];
    case "both":
      return [ask, comment, review];
    case "review":
      return [ask, cant("comment", `${words.name} holds new comments while your review is pending. Add this to the review instead.`), review];
    default:
      return actions satisfies never;
  }
}

const can = (mode: Action): SendOption => ({ mode, reason: null });
const cant = (mode: Action, reason: string): SendOption => ({ mode, reason });

/**
 * The option the box sends with: the one the reader last `picked`, in any box this session, if
 * it can send here; else the default, Review with a review pending and Comment otherwise; else the
 * first that can. With none that can, the first.
 */
export function selectedOf(options: readonly SendOption[], actions: BoxActions, picked: Action | null): SendOption {
  const fallback = pendingOf(actions) === null ? "comment" : "review";
  const usable = options.filter((option) => option.reason === null);
  const of = (mode: Action | null) => (option: SendOption) => option.mode === mode;
  return usable.find(of(picked)) ?? usable.find(of(fallback)) ?? usable.at(0) ?? options[0];
}

/** What sending as `mode` does, as the send button and its tooltip name it. */
export function sendLabelOf(subject: Subject, mode: Action): string {
  switch (mode) {
    case "ask":
      return "Ask the agent";
    case "comment":
      // A comment in a thread is a reply.
      return subject === "reply" ? "Reply" : "Comment";
    case "review":
      return "Add to review";
    default:
      return mode satisfies never;
  }
}


/** What sending as `mode` does, under its name in the Send as menu, in the words of the PR's forge. */
export function descriptionOf(mode: Action, actions: BoxActions, { name }: ForgeWords): string {
  switch (mode) {
    case "ask":
      return "Private. The agent answers in Review chat.";
    case "comment":
      return `Posts on ${name} now, for everyone.`;
    case "review":
      return pendingOf(actions) === null ? "Starts a pending review. Published when you finish it." : "Joins your pending review. Published when you finish it.";
    default:
      return mode satisfies never;
  }
}

/** The empty box's placeholder: what the draft goes as, in the words of the PR's forge. */
export function placeholderOf(subject: Subject, mode: Action, { name, item }: ForgeWords): string {
  return subject === "conversation" ? `Comment on this ${item}` : placeholders(name)[subject][mode];
}

const placeholders = (forge: string) =>
  ({
    lines: { ask: "Ask the agent about these lines", comment: `Leave a comment on ${forge}`, review: "Add a comment to your review" },
    reply: { ask: "Ask the agent about this thread", comment: `Reply on ${forge}`, review: "Add a reply to your review" },
  }) as const satisfies Record<Exclude<Subject, "conversation">, Record<Action, string>>;
