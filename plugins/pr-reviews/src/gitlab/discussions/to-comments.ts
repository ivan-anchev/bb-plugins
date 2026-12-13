// A merge request's discussions and the reader's drafts as the canonical comments: diff threads,
// the conversation and GitLab's own lines as the timeline, and the reader's pending review and how
// they may submit it. Pure.
import { reviewEventSchema, type ReviewEvent } from "../../comments/review-schema.ts";
import type { ForgeComment, ReviewThread } from "../../comments/thread-schema.ts";
import type { PrComments, TimelineItem } from "../../comments/timeline-schema.ts";
import type { GitLabUser } from "./comments-query.ts";
import type { Discussion, DraftNote, Note, Position } from "./notes.ts";
import { draftSetHandle } from "../draft-set.ts";
import type { DiffRefs } from "../pinned-diff.ts";
import { isOutdated, pathOf, subjectOf } from "./position.ts";

/** What the comments are read with besides the notes: the merge request's facts, the reader, and each author's bot flag by username. */
type CommentsContext = {
  webUrl: string;
  /** Who wrote the merge request; null for a deleted account. */
  author: string | null;
  diffRefs: DiffRefs;
  changedPaths: string[];
  reader: GitLabUser;
  /** GitLab lets the reader approve the merge request now. */
  canApprove: boolean;
  /** Who GitLab lists as the merge request's reviewers. */
  reviewers: ReadonlySet<string>;
  bots: ReadonlyMap<string, boolean>;
};

/**
 * The comments as the page shows them. A discussion of diff notes is a thread; any other
 * discussion's notes are the conversation's comments; a system note, wherever it is, is one of
 * GitLab's own lines; the conversation's comments and GitLab's lines are the timeline, oldest
 * first. A draft joins its diff thread after what is published there, opens a thread of its own, or
 * is a comment on the conversation after everything published, since it has no time.
 */
export function toPrComments(discussions: readonly Discussion[], drafts: readonly DraftNote[], context: CommentsContext): PrComments {
  // why by id: GitLab lists a reader's drafts in no order, and numbers them as it saves them.
  const ordered = [...drafts].sort((one, other) => one.id - other.id);
  const replies = repliesByDiscussion(ordered, context);
  const threads = [...discussions.flatMap((discussion) => diffThreadOf(discussion, replies, context)), ...ordered.flatMap((draft) => draftThreadOf(draft, context))];
  return {
    threads,
    timeline: [
      ...discussions.flatMap((discussion) => timelineNotesOf(discussion)).sort(oldestFirst).map((note) => timelineItemOf(note, context)),
      ...ordered.filter((draft) => onConversation(draft, threads)).map((draft) => draftItem(draftComment(draft, context))),
    ],
    changedPaths: context.changedPaths,
    viewer: { author: context.author === context.reader.username, pendingReviewId: draftSetHandle(drafts.map((draft) => draft.id)), events: reviewEventsOf(context) },
  };
}

/**
 * How the reader may submit a review: always as a comment; as an approval when GitLab lets them
 * approve; and as a request for changes when they are a listed reviewer who didn't write it and may
 * approve, as GitLab records one from no one else. GitLab answers any other request for changes
 * without an error and records the reader as having reviewed, so it is never offered.
 */
function reviewEventsOf({ author, reader, canApprove, reviewers }: CommentsContext): ReviewEvent[] {
  const requestsChanges = canApprove && reviewers.has(reader.username) && author !== reader.username;
  return reviewEventSchema.options.filter((event) => event === "COMMENT" || (event === "APPROVE" ? canApprove : requestsChanges));
}

type Replies = ReadonlyMap<string, ForgeComment[]>;

/** The discussion as a thread, its drafted replies last, when its first published note is on the diff. */
function diffThreadOf(discussion: Discussion, replies: Replies, context: CommentsContext): ReviewThread[] {
  const published = publishedNotesOf(discussion);
  const [first] = published;
  if (first?.type !== "DiffNote") return [];
  const comments = [...published.map((note) => noteComment(note, context)), ...(replies.get(discussion.id) ?? [])];
  return [threadAt(discussion.id, first.position, resolverOf(first), comments, context.diffRefs)];
}

/** A positioned draft as a thread of its own, which only the reader can see. */
const draftThreadOf = (draft: DraftNote, context: CommentsContext): ReviewThread[] =>
  draft.position === null ? [] : [threadAt(`draft_${draft.id}`, draft.position, null, [draftComment(draft, context)], context.diffRefs)];

/** The discussion's system notes, and its notes unless it is a diff thread. */
function timelineNotesOf(discussion: Discussion): Note[] {
  const onDiff = publishedNotesOf(discussion)[0]?.type === "DiffNote";
  return discussion.notes.filter((note) => note.system || !onDiff);
}

// GitLab's times are ISO 8601, in UTC; a stable sort keeps a discussion's notes in GitLab's order.
const oldestFirst = (one: Note, other: Note) => Date.parse(one.created_at) - Date.parse(other.created_at);

const timelineItemOf = (note: Note, context: CommentsContext): TimelineItem =>
  note.system ? { kind: "system", id: `note_${note.id}`, actor: note.author.username, createdAt: note.created_at, body: note.body } : { kind: "comment", id: `note_${note.id}`, comment: noteComment(note, context) };

// A draft is on the conversation unless it opens a thread or replies in one: a reply to a
// conversation thread, or to a discussion that is gone, shows there too, so no draft is ever hidden.
const onConversation = (draft: DraftNote, threads: readonly ReviewThread[]) =>
  draft.position === null && !threads.some((thread) => thread.id === draft.discussion_id);

const publishedNotesOf = (discussion: Discussion) => discussion.notes.filter((note) => !note.system);

function threadAt(id: string, position: Position, resolvedBy: string | null, comments: ForgeComment[], diffRefs: DiffRefs): ReviewThread {
  return { id, path: pathOf(position), resolvedBy, outdated: isOutdated(position, diffRefs), subject: subjectOf(position), comments };
}

// GitLab moves a deleted account's work to its "ghost" user.
const resolverOf = (note: Note): string | null => (note.resolved ? (note.resolved_by?.username ?? "ghost") : null);

function repliesByDiscussion(drafts: readonly DraftNote[], context: CommentsContext): Replies {
  const replies = new Map<string, ForgeComment[]>();
  for (const draft of drafts) {
    if (draft.discussion_id !== null) replies.set(draft.discussion_id, [...(replies.get(draft.discussion_id) ?? []), draftComment(draft, context)]);
  }
  return replies;
}

const noteComment = (note: Note, context: CommentsContext): ForgeComment => ({
  id: note.id,
  url: `${context.webUrl}#note_${note.id}`,
  // why not a bot when GitLab's list of users leaves an author out: there is no flag to read, and
  // only GitLab's own flag makes an account a bot.
  author: { login: note.author.username, bot: context.bots.get(note.author.username) ?? false },
  body: note.body,
  createdAt: note.created_at,
  pending: false,
});

// A draft has no page of its own and no time: GitLab keeps neither until it is published.
const draftComment = (draft: DraftNote, { webUrl, reader }: CommentsContext): ForgeComment => ({
  id: draft.id,
  url: webUrl,
  author: { login: reader.username, bot: reader.bot },
  body: draft.note,
  createdAt: null,
  pending: true,
});

const draftItem = (comment: ForgeComment): TimelineItem => ({ kind: "comment", id: `draft_${comment.id}`, comment });
