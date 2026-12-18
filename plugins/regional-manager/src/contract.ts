// The app <-> server contract and the records it carries. Shared by server.ts and the app: pure
// zod plus defineRpcContract.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { agentIdSchema } from "./model/agent/agent.ts";
import { attachmentIdSchema } from "./model/attachment.ts";
import { compactAtSchema } from "./model/compaction/compact-at.ts";
import { needsYouSchema } from "./model/board/board-groups.ts";
import { openIssuesSchema } from "./model/board/open-issues.ts";
import { noteIdSchema } from "./model/chat/note.ts";
import type { Subject } from "./model/chat/news/subject.ts";
import { answerSchema, decisionIdSchema, decisionSchema } from "./model/decision.ts";
import { executionSchema } from "./model/agent/execution.ts";
import { commentIdSchema } from "./model/feed/comment-id.ts";
import { commentTextSchema, submissionIdSchema } from "./model/feed/comment.ts";
import { entrySchema } from "./model/feed/entry.ts";
import { roundBodySchema, roundKeySchema, type RoundKey } from "./model/feed/round.ts";
import { descriptionSchema, doneCriteriaSchema, issueIdSchema, type IssueId } from "./model/issue/issue.ts";
import { jiraTicketSchema } from "./model/issue/jira/jira-ticket.ts";
import { kindSchema } from "./model/issue/kind.ts";
import { issueStatusSchema } from "./model/issue/status.ts";
import { memoryContentSchema, memoryFileSchema, memorySnapshotSchema, memoryVersionSchema, writeOutcomeSchema } from "./model/memory-file.ts";
import { prSnapshotSchema, prUnavailableSchema } from "./model/verdict/pr.ts";
import { newProfileSchema, profileSchema } from "./model/profile/profile.ts";
import { coordinatorIdSchema, type CoordinatorId } from "./model/role.ts";

/**
 * A started regional manager: its memory is keyed by `id`, and it works on `projectId`. Its profile
 * without its name, which is its thread's title (profile.ts).
 */
export const coordinatorSchema = z.object({
  id: coordinatorIdSchema,
  /** The thread the user opens: its chat, or its own thread while it has none. */
  threadId: z.string().min(1),
  /** The thread the manager runs in: wakes, spawns, compaction and attachments. The same as threadId without a chat. */
  workThreadId: z.string().min(1),
  projectId: z.string().min(1),
  description: profileSchema.shape.description,
  avatar: profileSchema.shape.avatar,
});
/**
 * A started manager as the panel and the managers' readers list it: its work thread null while it was
 * started in a chat whose first message hasn't reached one yet, as a goal scheduled for later.
 */
export const listedCoordinatorSchema = coordinatorSchema.extend({ workThreadId: coordinatorSchema.shape.workThreadId.nullable() });
export type ListedCoordinator = z.infer<typeof listedCoordinatorSchema>;

export type Coordinator = z.infer<typeof coordinatorSchema>;

/**
 * A regional manager not started yet: created on the New page with its profile and no thread, which
 * the goal sent from its page starts, titled with `name`.
 */
export const notStartedSchema = profileSchema.extend({ id: coordinatorIdSchema });
export type NotStarted = z.infer<typeof notStartedSchema>;

/** Every read of the list carries it; a create, a start, a bind, a delete or a profile edit invalidates it. */
export const COORDINATORS_TAG = "coordinators";

/** Every read of one regional manager's memory carries it; any write to its files invalidates it. */
export const memoryTag = (id: CoordinatorId): string => `memory:${id}`;
const memoryTags = ({ coordinatorId }: { coordinatorId: CoordinatorId }) => [memoryTag(coordinatorId)];

/** Every read of one regional manager's board carries it; an issue filed or changed, an agent started or ended, or an agent's thread changing status, invalidates it. */
export const boardTag = (id: CoordinatorId): string => `board:${id}`;

/** Every read of a chat message's notes carries one per note; a reply's anchor found as its turn ends invalidates its note's (chat/reply-anchor.ts). */
export const noteTag = (id: string): string => `note:${id}`;

/** Every read of one regional manager's settings carries it; setting any of them invalidates it. */
export const settingsTag = (id: CoordinatorId): string => `settings:${id}`;

/** An agent as the board names it, with the thread it opens (null: none to open). */
const shownAgentSchema = z.object({ id: agentIdSchema, threadId: z.string().nullable() });

/** Every read of one issue's feed or of its rounds' bodies carries it; a write counted for the issue (issue-tags.ts) invalidates it. */
export const issueTag = (coordinatorId: CoordinatorId, issueId: IssueId): string => `issue:${coordinatorId}/${issueId}`;

/**
 * An agent that held an issue, as its tab names it: its thread while bb still has it (null: none to
 * open), the provider it runs on, and when it ended (null: it holds the issue), which orders the tab's
 * Assignee field.
 */
const assigneeSchema = shownAgentSchema.extend({ providerId: executionSchema.shape.providerId, ended: z.object({ at: z.number() }).nullable() });

/**
 * An issue in its tab, beyond its board row (which the tab reads with the board): what it is about,
 * its agent's brief, its done-criteria, what it depends on and what depends on it, every agent that
 * held it, and its feed, oldest first (entry.ts).
 */
const issueFeedSchema = z.object({
  description: descriptionSchema,
  /** Its agent's brief, which its tab folds under the description (null: not written yet). why sent: a follow-up's lists the findings it is about (rounds/follow-up.ts). why no length check: a follow-up's is written by the plugin, and may run past what issue_create takes. */
  brief: z.string().nullable(),
  doneCriteria: doneCriteriaSchema,
  dependsOn: z.array(issueIdSchema),
  blocks: z.array(issueIdSchema),
  agents: z.array(assigneeSchema),
  entries: z.array(entrySchema),
});
export type IssueFeed = z.infer<typeof issueFeedSchema>;

/** A round's address for roundBodies: its regional manager, its issue and its round. why one string: a keyed read is keyed by strings. */
export const roundBodyKey = (coordinatorId: CoordinatorId, issueId: IssueId, round: RoundKey): string => `${coordinatorId}/${issueId}/${round}`;
const roundBodyKeySchema = z
  .string()
  .transform((key) => key.split("/"))
  .pipe(z.tuple([coordinatorIdSchema, issueIdSchema, roundKeySchema]))
  .transform(([coordinatorId, issueId, round]) => ({ coordinatorId, issueId, round }));
/** The round a roundBodies key names; null for a key no roundBodyKey made. */
export const parseRoundBodyKey = (key: string) => roundBodyKeySchema.safeParse(key).data ?? null;

/**
 * One issue on the board, as its view reads now: its kind, its parent (null: none), how many of its
 * sub-issues are Done of how many (null: it has none), the open issues it or its parent depends on
 * (none: nothing blocks it), the open issues that depend on it while it is open itself (none: it
 * blocks nothing), its status, why it waits on the user (null: it doesn't; the board then shows
 * it under Needs you, with this reason under its title), its latest agent
 * (null: none started) with that agent's thread while bb runs it (null: archived or deleted), its
 * pull request as last read (null: none seen), and the Jira ticket it was started from (null: none). Its rounds are in its feed (`issueFeed`).
 */
const issueRowSchema = z.object({
  id: issueIdSchema,
  kind: kindSchema,
  parentId: issueIdSchema.nullable(),
  subIssues: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).nullable(),
  blockedBy: z.array(issueIdSchema),
  blocks: z.array(issueIdSchema),
  title: z.string(),
  status: issueStatusSchema,
  needsYou: z.string().nullable(),
  headline: z.string().nullable(),
  agent: shownAgentSchema.nullable(),
  pr: prSnapshotSchema.nullable(),
  jira: jiraTicketSchema.nullable(),
});
export type IssueRow = z.infer<typeof issueRowSchema>;

/**
 * The board: whether done handoffs are verified, how many files had changed in the coordinating
 * thread's own working tree when the turn that warned of them ended, and when (null: none, or it
 * was clean again since), why the latest read of an issue's pull request failed (null: none did),
 * every decision put to the user in the order asked, then every issue in the order filed. The board
 * draws only the open decisions; the answered ones are carried so the browser drops what was typed to
 * them, and each stays among its issue's decisions in the issue's feed.
 */
const boardSchema = z.object({
  verify: z.boolean(),
  ownEdits: z.object({ fileCount: z.number().int().min(1), at: z.number() }).nullable(),
  prUnavailable: prUnavailableSchema.pick({ forge: true, reason: true }).nullable(),
  decisions: z.array(decisionSchema),
  issues: z.array(issueRowSchema),
});
export type Board = z.infer<typeof boardSchema>;

/**
 * A regional manager's settings, as its Board's Settings menu shows them: when its context is
 * compacted, the threshold set (null: the default) beside its model's context window, as bb last
 * measured it (null: not measured yet), from which the menu works out the tokens each choice comes
 * to (compact-at.ts); and whether its Board shows a status with no issues. why not on the board: the
 * window is bb's, and the board reads again only when the plugin's facts change.
 */
const settingsSchema = z.object({ compactAt: compactAtSchema.nullable(), modelContextWindow: z.number().nullable(), showEmptyStatuses: z.boolean() });
export type Settings = z.infer<typeof settingsSchema>;

type ComposedPart = NewThreadRequest["input"][number];
// why only a part's type, and a text part's text, checked: bb validates the rest at the spawn, and the plugin reads nothing else of it.
const composedPartSchema = z.custom<ComposedPart>(
  (value) => z.union([z.looseObject({ type: z.literal("text"), text: z.string() }), z.looseObject({ type: z.string().refine((type) => type !== "text") })]).safeParse(value).success,
  "Expected a part of the composer's message",
);

/**
 * What bb's new-thread composer submits that starts a regional manager: the project, what it runs on,
 * where (bb validates the environment at the spawn), and the message, whose text is its goal. Only
 * these fields reach the spawn: any other is dropped, as is `executionInputSources`, so bb counts
 * every execution field as chosen and runs exactly what the composer showed.
 */
const composerRequestSchema = executionSchema.extend({
  projectId: z.string().min(1),
  permissionMode: z.enum(["accept-edits", "auto", "full"]),
  serviceTier: z.string().optional(),
  sessionOptions: z.custom<NonNullable<NewThreadRequest["sessionOptions"]>>((value) => z.record(z.string(), z.unknown()).safeParse(value).success).optional(),
  environment: z.custom<NewThreadRequest["environment"]>((value) => z.looseObject({ type: z.string() }).safeParse(value).success, "Expected where the thread runs"),
  input: z.array(composedPartSchema).refine((parts) => parts.some((part) => part.type === "text" && part.text.trim() !== ""), "A goal needs text"),
  sendAt: z.number().optional(),
});
export type ComposerRequest = z.infer<typeof composerRequestSchema>;

/**
 * What the work thread of a manager started in a chat is spawned on, kept from its start: the
 * composer's choices without its message, which the chat passes on as the work thread's first.
 */
export const startChoicesSchema = composerRequestSchema.omit({ input: true, sendAt: true });
export type StartChoices = z.infer<typeof startChoicesSchema>;

/** The text the user typed in bb's composer: every text part bb shows, in order; never its agent-only text, as a resolved plugin mention's context. */
export const typedText = ({ input }: Pick<ComposerRequest, "input">): string => input.flatMap((part) => (part.type === "text" && part.visibility !== "agent-only" ? [part.text] : [])).join("\n\n");

/** A memory file as the board's Memory lists it: its name, the start of its text (model/memory-file.ts `previewOf`) and when it last changed, in epoch ms. */
const memoryEntrySchema = z.object({ file: memoryFileSchema, preview: z.string(), modifiedAt: z.number() });
export type MemoryEntry = z.infer<typeof memoryEntrySchema>;

/**
 * What other plugins may read, published to them as discoverable (server.ts). A cross-plugin contract:
 * the Activity Sidebar reads each started manager's `id`, `threadId`, `description` and `avatar` to
 * draw its Managers view, and each one's `openIssues` for its hover card, so those keep their names
 * and shapes (skills/crew-board/SKILL.md).
 */
export const publishedContract = defineRpcContract({
  /** Every regional manager whose thread exists, and every one not started yet, each newest first. */
  coordinators: {
    input: z.object({}),
    output: z.object({ coordinators: z.array(listedCoordinatorSchema), notStarted: z.array(notStartedSchema) }),
    tags: () => [COORDINATORS_TAG],
    experimental_description: "Every regional manager: a started one's thread, the thread its model works in, its project, description and avatar; one not started yet with its name.",
  },
  /**
   * Each of these regional managers' open work (model/board/open-issues.ts), read from its board's
   * own rows; none for an unknown id, or one not started. Each one reads again when its board does.
   */
  openIssues: {
    input: z.object({ keys: z.array(coordinatorIdSchema) }),
    output: z.record(z.string(), openIssuesSchema),
    keyTags: (key) => [boardTag(coordinatorIdSchema.parse(key))],
    experimental_description:
      "Each regional manager's open work, keyed by its id: the issues waiting on the user, with why; the issues under way (Verifying, Reviewing, In progress); the parents of listed sub-issues not listed themselves; and the open decisions naming no listed issue.",
  },
});

/** A note's picture and details, as a chat message draws them under its summary. */
const shownNoteSchema = z.object({ id: noteIdSchema, visual: z.string().nullable(), details: z.string().nullable() });
/** What news is about: one of the manager's issues, which shows its live status, or its short name for it. */
const subjectSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("issue"), issueId: issueIdSchema }), z.object({ kind: z.literal("words"), words: z.string() })]) satisfies z.ZodType<Subject>;
/**
 * One update in a batch of news: its picture and details, its summary, when it was written, and, when
 * it has one, the work thread's message its Show in work thread opens at (absent: it has none).
 */
const updateSchema = shownNoteSchema.extend({ summary: z.string(), at: z.number(), opensAt: z.number().int().optional() });
/** A subject's row in a batch: what it is about (null: nothing, a row of its own), its latest update, and the updates that one replaced, newest first. */
const newsRowSchema = z.object({ about: subjectSchema.nullable(), latest: updateSchema, earlier: z.array(updateSchema) });

/**
 * A chat message's notes as the plugin's directive draws them (app/chat/notes.tsx): the manager whose
 * board a subject's status is read from, and the work thread they were written in, whose files they
 * name: its id and project, which bb's Markdown resolves inline-vis files from, and where its storage
 * is, which local paths and file links resolve against. One note is its picture and details, with,
 * when it is news, when it was written and what it is about (null: an answer, which shows neither);
 * several are a batch of news, one row per subject, rows with a now update first, then newest first;
 * an answer carrying news is the answer's picture and details, then the news' rows, one note or several.
 */
const chatNotesSchema = z.object({
  coordinatorId: coordinatorIdSchema,
  work: z.object({ threadId: z.string(), projectId: z.string(), hostId: z.string(), storageRootPath: z.string() }),
  message: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("note"), note: shownNoteSchema, news: z.object({ at: z.number(), about: subjectSchema.nullable() }).nullable() }),
    z.object({ kind: z.literal("batch"), rows: z.tuple([newsRowSchema], newsRowSchema) }),
    z.object({ kind: z.literal("answer"), note: shownNoteSchema, rows: z.tuple([newsRowSchema], newsRowSchema) }),
  ]),
});
export type ChatNotes = z.infer<typeof chatNotesSchema>;

/** What only this plugin's own app calls. */
export const privateContract = defineRpcContract({
  /** The machine running bb, which a new thread's worktree is made on (null before one has joined). */
  primaryHost: {
    input: z.object({}),
    output: z.object({ hostId: z.string().nullable() }),
  },
  /**
   * Creates a regional manager with this profile and no thread: its goal, sent from its page, starts
   * it (startCoordinator). An `auto` avatar is picked as it is saved, a look no other manager has while one is free.
   */
  createCoordinator: {
    input: z.object({ profile: newProfileSchema }),
    output: z.object({ coordinatorId: coordinatorIdSchema }),
  },
  /**
   * Starts a regional manager from bb's composer on its page: spawns its thread, titled with its
   * name, on what the composer picked, with the request's text as its first message and its GOAL.md.
   * Idempotent: a regional manager already started answers with its thread, and spawns nothing.
   */
  startCoordinator: {
    input: z.object({ coordinatorId: coordinatorIdSchema, request: composerRequestSchema }),
    output: z.object({ threadId: z.string() }),
  },
  /** Replaces a regional manager's profile: retitles its threads (its chat and its work thread) with the name once it has them, and keeps the rest. */
  setProfile: {
    input: z.object({ coordinatorId: coordinatorIdSchema, profile: profileSchema }),
    output: z.object({}),
  },
  /** Deletes a regional manager not started yet. One with a thread is refused: archiving or deleting its thread in bb removes it. */
  deleteCoordinator: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: z.object({}),
  },
  /**
   * The Chat switch of a started regional manager. On (Claude Code or Codex only): a chat, a thread
   * the user talks to it in, on the plugin's desk, with its own thread hidden behind it as its work
   * thread and its agents nested under the chat. Off: its own thread visible again with its agents
   * under it, named as the chat was, and every chat it had archived once the chat's waiting news is
   * posted there; refused while bb holds a message in the chat still to send. On again, a new chat.
   * Idempotent either way. Returns the thread the user opens it in now, also when aligning the
   * threads failed after the switch moved that thread: each tick retries it until bb accepts it.
   */
  setChat: {
    input: z.object({ coordinatorId: coordinatorIdSchema, on: z.boolean() }),
    output: z.object({ threadId: z.string() }),
  },
  /** A regional manager's board. */
  board: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: boardSchema,
    tags: ({ coordinatorId }) => [boardTag(coordinatorId)],
  },
  /** One issue's feed, read again whenever that issue's facts change, and only then. */
  issueFeed: {
    input: z.object({ coordinatorId: coordinatorIdSchema, issueId: issueIdSchema }),
    output: issueFeedSchema,
    tags: ({ coordinatorId, issueId }) => [issueTag(coordinatorId, issueId)],
  },
  /** The bodies of the rounds a reader opened, each read alone and again when its issue changes; null for a key that names no round. */
  roundBodies: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(z.string(), roundBodySchema.nullable()),
    keyTags: (key) => {
      const named = parseRoundBodyKey(key);
      return named === null ? [] : [issueTag(named.coordinatorId, named.issueId)];
    },
  },
  /**
   * Posts the user's comment on an issue, from its tab, answering `replyTo`, a comment of the same
   * issue (null: none), and wakes its regional manager, whose every comment of theirs it is: it
   * replies, records a decision, or tells the issue's agent. `submission` is the press of Send it
   * came from: sent again, as when a lost answer is retried, it answers the same comment's id and
   * posts nothing more.
   */
  commentIssue: {
    input: z.object({ coordinatorId: coordinatorIdSchema, issueId: issueIdSchema, text: commentTextSchema, replyTo: commentIdSchema.nullable(), submission: submissionIdSchema }),
    output: z.object({ commentId: commentIdSchema }),
  },
  /**
   * Turns verification of the regional manager's done handoffs on or off. It applies to handoffs
   * made after it; a handoff keeps the verdict it was made with. The only way to change it: no tool can.
   */
  setVerify: {
    input: z.object({ coordinatorId: coordinatorIdSchema, verify: z.boolean() }),
    output: z.object({}),
  },
  /** The regional manager's settings (settingsSchema). */
  settings: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: settingsSchema,
    tags: ({ coordinatorId }) => [settingsTag(coordinatorId)],
  },
  /** Sets when the regional manager's context is compacted (null: back to the default). A percent outside 10 to 90, or fewer than 50,000 tokens, is refused. */
  setCompactAt: {
    input: z.object({ coordinatorId: coordinatorIdSchema, compactAt: compactAtSchema.nullable() }),
    output: z.object({}),
  },
  /** Shows or hides the statuses with no issues on the regional manager's Board, each under its header with a 0 count. */
  setShowEmptyStatuses: {
    input: z.object({ coordinatorId: coordinatorIdSchema, show: z.boolean() }),
    output: z.object({}),
  },
  /**
   * Shows a question the regional manager asked on no issue as its card in the manager's chat again,
   * after any card it shows now: one set aside with Stop. Nothing for a question settled, on an
   * issue, already shown, or of a manager with no chat.
   */
  showQuestion: {
    input: z.object({ coordinatorId: coordinatorIdSchema, decisionId: decisionIdSchema }),
    output: z.object({}),
  },
  /** Stores the user's answer to a decision and wakes its regional manager. A decision is answered once: a second answer is refused, as is one to the plugin's question at an issue's cap once the issue closed. */
  answerDecision: {
    input: z.object({ coordinatorId: coordinatorIdSchema, decisionId: decisionIdSchema, answer: answerSchema }),
    output: z.object({}),
  },
  /**
   * How many issues sit under Needs you on each of these regional managers' boards, counted from
   * what its board reads. Each one reads again when its board does.
   */
  needsYou: {
    input: z.object({ keys: z.array(coordinatorIdSchema) }),
    output: z.record(z.string(), needsYouSchema),
    keyTags: (key) => [boardTag(coordinatorIdSchema.parse(key))],
  },
  /** The files in a regional manager's memory folder on the bb server, in the folder's order. */
  memoryList: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: z.object({ files: z.array(memoryEntrySchema) }),
    tags: memoryTags,
  },
  /** One memory file whole, with its version (null text: it doesn't exist), at its revision. */
  memoryRead: {
    input: z.object({ coordinatorId: coordinatorIdSchema, file: memoryFileSchema }),
    output: memorySnapshotSchema,
    tags: memoryTags,
  },
  /** Replaces a memory file if it is still `baseVersion`, as crew_memory_write does; else writes nothing. */
  memoryWrite: {
    input: z.object({ coordinatorId: coordinatorIdSchema, file: memoryFileSchema, content: memoryContentSchema, baseVersion: memoryVersionSchema }),
    output: writeOutcomeSchema,
  },
  /**
   * The notes a manager's chat message names, for its directive: only notes of one started manager,
   * the first named; null when it has none of them, as once the manager is gone. why up to 500: a
   * batch carries every piece of news that waited while the user was away.
   */
  chatNotes: {
    input: z.object({ ids: z.array(noteIdSchema).min(1).max(500) }),
    output: chatNotesSchema.nullable(),
    tags: ({ ids }) => ids.map(noteTag),
  },
  /**
   * Where Show in work thread opens on a message of a manager's chat: its work thread, at the work
   * turn that wrote the message's first note (messageSeq null: none known, as for the plugin's own
   * lines, which open it unanchored). Null when the thread is no manager's chat with a work thread.
   */
  workTurnOfMessage: {
    input: z.object({ threadId: z.string().min(1), messageSeq: z.number().int() }),
    output: z.object({ workThreadId: z.string(), messageSeq: z.number().int().nullable() }).nullable(),
  },
  /**
   * Writes a Markdown attachment into its manager's thread storage, where bb's side panel can open it,
   * and names it there: the manager's thread and the path in its storage (open-attachment.ts).
   */
  openAttachment: {
    input: z.object({ coordinatorId: coordinatorIdSchema, id: attachmentIdSchema }),
    output: z.object({ threadId: z.string(), path: z.string() }),
  },
});

/** Every method the app calls, published or not. */
export const coordinatorContract = { ...publishedContract, ...privateContract };
