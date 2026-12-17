// What the plugin tells a regional manager about: every fact it observes about its issues, agents and
// memory, the reminders it set itself and the user's answers to its decisions, stored whole.
// Agent-written text (an answer, an error, a question) lives only here and in crew_catch_up, never in
// the doorbell that announces it; so does the user's answer to a decision, kept with the decision.
import { z } from "zod";
import { agentIdSchema, endedHowSchema } from "../agent/agent.ts";
import { commentIdSchema } from "../feed/comment-id.ts";
import { decisionIdSchema } from "../decision.ts";
import { handoffIdSchema, handoffStatusSchema } from "../agent/handoff.ts";
import { issueIdSchema } from "../issue/issue.ts";
import { issueStatusSchema } from "../issue/status.ts";
import { memoryFileSchema } from "../memory-file.ts";
import { reminderIdSchema, reminderNoteSchema } from "../reminder.ts";
import { checkIdSchema } from "../verdict/check.ts";
import { compactAtSchema } from "../compaction/compact-at.ts";
import { prChangeSchema, prSnapshotSchema } from "../verdict/pr.ts";

/** What the plugin tells a regional manager about itself, its memory, its reminders and its decisions: no issue or agent in them. */
const managerEvents = [
  /** The user turned verification of done handoffs on or off on the board. */
  z.object({ kind: z.literal("verification-toggled"), verify: z.boolean() }),
  /** The user gave the manager a chat (`on`): from now on they talk to it there, and it reaches them only with crew_reply; or took it away, and they read its own thread again. */
  z.object({ kind: z.literal("chat-switched"), on: z.boolean() }),
  /** The user set when the manager's context is compacted (null: back to the default). */
  z.object({ kind: z.literal("compact-at-changed"), compactAt: compactAtSchema.nullable() }),
  /** The user saved a memory file in the Memory editor. */
  z.object({ kind: z.literal("memory-edited"), file: memoryFileSchema }),
  /** A reminder the coordinating thread set came due at `dueAt`; `everyMs` is how often it repeats (null: it was a one-off, and is gone). */
  z.object({ kind: z.literal("reminder"), reminderId: reminderIdSchema, note: reminderNoteSchema, dueAt: z.number(), everyMs: z.number().int().positive().nullable() }),
  /** The user answered a decision the coordinating thread put to them with crew_ask_user. */
  z.object({ kind: z.literal("decision-answered"), decisionId: decisionIdSchema }),
  /** A turn of the coordinating thread ended with `fileCount` changed files in its own environment's working tree (see ownTreeEventAfter). */
  z.object({ kind: z.literal("coordinator-edited-files"), fileCount: z.number().int().min(1) }),
  /** A turn of the coordinating thread ended with its own working tree clean again, after a `coordinator-edited-files`. */
  z.object({ kind: z.literal("coordinator-tree-clean") }),
] as const;

const onAgent = { issueId: issueIdSchema, agentId: agentIdSchema };

/**
 * What the plugin tells a regional manager about its issues and agents. Every event about work
 * names its issue; one about a thread names the agent too; one about a verdict names the check.
 */
export const inboxEventSchema = z.discriminatedUnion("kind", [
  /** An agent's handoff no verifier checks, announced at once: blocked, gave up, or done on an issue nothing verifies. A done one a verifier checks is announced as `checked`, with its verdict. */
  z.object({ kind: z.literal("handoff"), ...onAgent, handoffId: handoffIdSchema, status: handoffStatusSchema }),
  /**
   * A check is final and nothing goes back to its agent, or verification was off. `asked`: the
   * question its settling put to the user at the issue's cap (rounds/cap.ts), recorded in the same
   * transaction, so the failure that asked is known whatever order the checks settled in; null when
   * it asked none. why a default: an event recorded before the cap asked nothing.
   */
  z.object({ kind: z.literal("checked"), issueId: issueIdSchema, checkId: checkIdSchema, asked: decisionIdSchema.nullable().default(null) }),
  /** A check failed, and the plugin sent its findings back to the agent as its fix round `round`. */
  z.object({ kind: z.literal("sent-back"), ...onAgent, checkId: checkIdSchema, round: z.number().int().min(1) }),
  /**
   * An agent's turn ended with no handoff standing; `lastAnswer` is its last answer, whole (null:
   * none). `voided`: why that turn's end ended its done handoff of a commit (turn-end.ts), null when
   * none stood. why a default: an event recorded before it voided none.
   */
  z.object({ kind: z.literal("idle-without-handoff"), ...onAgent, lastAnswer: z.string().nullable(), voided: z.string().nullable().default(null) }),
  /**
   * An agent whose done handoff stands ended a turn its regional manager's message asked for, its
   * code unchanged (turn-end.ts): its handoff still stands, and `lastAnswer` is its answer, whole (null: none).
   */
  z.object({ kind: z.literal("answered"), ...onAgent, lastAnswer: z.string().nullable() }),
  /** An agent's thread failed; `error` is bb's message for it (null: none). */
  z.object({ kind: z.literal("failed"), ...onAgent, error: z.string().nullable() }),
  /** An agent waits on the user's answer or approval in its thread; `question` says what it asks. */
  z.object({ kind: z.literal("needs-input"), ...onAgent, question: z.string() }),
  /** The pull request of the agent's branch changed meaningfully (see meaningfulChanges): what changed, and the pull request as read then. */
  z.object({ kind: z.literal("pr"), ...onAgent, pr: prSnapshotSchema, changes: z.array(prChangeSchema).min(1) }),
  /** The issue's agent ended before its work reached Reviewing, Verifying, In review or Done, so the issue rests in Todo again. */
  z.object({ kind: z.literal("returned-to-todo"), ...onAgent, how: endedHowSchema.exclude(["spawn-failed", "replaced"]) }),
  /** The issue `by`, the last of its dependencies still open, closed without the manager closing it (a merge, a report), and stands `closedAs` (relations.ts unblockedSince). */
  z.object({ kind: z.literal("unblocked"), issueId: issueIdSchema, by: issueIdSchema, closedAs: issueStatusSchema.extract(["done", "canceled"]) }),
  /** The user commented on the issue from its tab: every comment of theirs is the regional manager's to act on. */
  z.object({ kind: z.literal("comment-to-you"), issueId: issueIdSchema, commentId: commentIdSchema }),
  /** The agent holding the issue commented on it with issue_comment. */
  z.object({ kind: z.literal("comment"), ...onAgent, commentId: commentIdSchema }),
  ...managerEvents,
]);
export type InboxEvent = z.infer<typeof inboxEventSchema>;

/** An event as stored: numbered in the order it was recorded, at the time it was. */
export type StoredEvent = { id: number; at: number; event: InboxEvent };

/**
 * Whether an event of each kind wakes its coordinating thread on its own. One that doesn't waits,
 * unannounced, for the next one that does, and is listed in that doorbell and in the catch-up. why
 * `sent-back` and `coordinator-tree-clean` don't: they leave the thread nothing to do, and a turn
 * costs tokens and context. why `coordinator-edited-files` does: only the thread can move its change
 * to an agent, and with no agent at work nothing else may wake it for hours. It can't wake the thread
 * in a loop: the turn it starts ends with the same count, which records nothing.
 */
const WAKES: Record<InboxEvent["kind"], boolean> = {
  handoff: true,
  checked: true,
  "sent-back": false,
  "idle-without-handoff": true,
  // why: the manager sent the errand, and only the agent's answer says how it went, as a rerun refused for permissions.
  answered: true,
  failed: true,
  "needs-input": true,
  pr: true,
  // why: only the regional manager can plan the issue again.
  "returned-to-todo": true,
  // why: only the regional manager starts its agent.
  unblocked: true,
  // why: only the regional manager answers the user, and only it tells the agent.
  "comment-to-you": true,
  // why not: an agent's comment answers someone on the issue, and asks nothing of the regional manager that its handoff won't.
  comment: false,
  "verification-toggled": true,
  // why: its rules for reaching the user change now, and its session's instructions only at its next session.
  "chat-switched": true,
  // why not: the plugin compacts, not the manager, so the change asks nothing of it; it reads it with its next wake.
  "compact-at-changed": false,
  "memory-edited": true,
  reminder: true,
  "decision-answered": true,
  "coordinator-edited-files": true,
  "coordinator-tree-clean": false,
};

export const wakes = (event: InboxEvent): boolean => WAKES[event.kind];
