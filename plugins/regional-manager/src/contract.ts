import { defineRpcContract } from "@get-bb/plugin-sdk";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { agentIdSchema } from "./model/agent/agent.ts";
import { attachmentIdSchema } from "./model/attachment.ts";
import { diffStatSchema } from "./model/changes/diff-stat.ts";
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
import { pictureSchema, pictureSizeSchema } from "./model/profile/roster/picture.ts";
import { coordinatorIdSchema, type CoordinatorId } from "./model/role.ts";

export const coordinatorSchema = z.object({
  id: coordinatorIdSchema,
  threadId: z.string().min(1),
  workThreadId: z.string().min(1),
  projectId: z.string().min(1),
  description: profileSchema.shape.description,
  avatar: profileSchema.shape.avatar,
});
export const listedCoordinatorSchema = coordinatorSchema.extend({ workThreadId: coordinatorSchema.shape.workThreadId.nullable() });
export type ListedCoordinator = z.infer<typeof listedCoordinatorSchema>;

export type Coordinator = z.infer<typeof coordinatorSchema>;

export const notStartedSchema = profileSchema.extend({ id: coordinatorIdSchema });
export type NotStarted = z.infer<typeof notStartedSchema>;

export const COORDINATORS_TAG = "coordinators";

export const memoryTag = (id: CoordinatorId): string => `memory:${id}`;
const memoryTags = ({ coordinatorId }: { coordinatorId: CoordinatorId }) => [memoryTag(coordinatorId)];

export const boardTag = (id: CoordinatorId): string => `board:${id}`;

export const noteTag = (id: string): string => `note:${id}`;

export const settingsTag = (id: CoordinatorId): string => `settings:${id}`;

const shownAgentSchema = z.object({ id: agentIdSchema, threadId: z.string().nullable() });

const workingAgentSchema = shownAgentSchema.extend({ environmentId: z.string().nullable() });

export const issueTag = (coordinatorId: CoordinatorId, issueId: IssueId): string => `issue:${coordinatorId}/${issueId}`;

const assigneeSchema = shownAgentSchema.extend({ providerId: executionSchema.shape.providerId, ended: z.object({ at: z.number() }).nullable() });

const issueFeedSchema = z.object({
  description: descriptionSchema,
  brief: z.string().nullable(),
  doneCriteria: doneCriteriaSchema,
  dependsOn: z.array(issueIdSchema),
  blocks: z.array(issueIdSchema),
  agents: z.array(assigneeSchema),
  entries: z.array(entrySchema),
});
export type IssueFeed = z.infer<typeof issueFeedSchema>;

export const roundBodyKey = (coordinatorId: CoordinatorId, issueId: IssueId, round: RoundKey): string => `${coordinatorId}/${issueId}/${round}`;
const roundBodyKeySchema = z
  .string()
  .transform((key) => key.split("/"))
  .pipe(z.tuple([coordinatorIdSchema, issueIdSchema, roundKeySchema]))
  .transform(([coordinatorId, issueId, round]) => ({ coordinatorId, issueId, round }));
export const parseRoundBodyKey = (key: string) => roundBodyKeySchema.safeParse(key).data ?? null;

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
  agent: workingAgentSchema.nullable(),
  pr: prSnapshotSchema.nullable(),
  changesAtHandoff: diffStatSchema.nullable(),
  jira: jiraTicketSchema.nullable(),
});
export type IssueRow = z.infer<typeof issueRowSchema>;

const boardSchema = z.object({
  verify: z.boolean(),
  ownEdits: z.object({ fileCount: z.number().int().min(1), at: z.number() }).nullable(),
  prUnavailable: prUnavailableSchema.pick({ forge: true, reason: true }).nullable(),
  decisions: z.array(decisionSchema.omit({ askedBy: true })),
  issues: z.array(issueRowSchema),
});
export type Board = z.infer<typeof boardSchema>;

const settingsSchema = z.object({ compactAt: compactAtSchema.nullable(), modelContextWindow: z.number().nullable(), showEmptyStatuses: z.boolean() });
export type Settings = z.infer<typeof settingsSchema>;

type ComposedPart = NewThreadRequest["input"][number];
const composedPartSchema = z.custom<ComposedPart>(
  (value) => z.union([z.looseObject({ type: z.literal("text"), text: z.string() }), z.looseObject({ type: z.string().refine((type) => type !== "text") })]).safeParse(value).success,
  "Expected a part of the composer's message",
);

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

export const startChoicesSchema = composerRequestSchema.omit({ input: true, sendAt: true });
export type StartChoices = z.infer<typeof startChoicesSchema>;

export const typedText = ({ input }: Pick<ComposerRequest, "input">): string => input.flatMap((part) => (part.type === "text" && part.visibility !== "agent-only" ? [part.text] : [])).join("\n\n");

const memoryEntrySchema = z.object({ file: memoryFileSchema, preview: z.string(), modifiedAt: z.number() });
export type MemoryEntry = z.infer<typeof memoryEntrySchema>;

export const publishedContract = defineRpcContract({
  coordinators: {
    input: z.object({ pictureSize: pictureSizeSchema.optional(), gestures: z.boolean().optional() }),
    output: z.object({ coordinators: z.array(listedCoordinatorSchema.extend({ picture: pictureSchema.optional() })), notStarted: z.array(notStartedSchema) }),
    tags: () => [COORDINATORS_TAG],
    experimental_description: "Every regional manager: a started one's thread, the thread its model works in, its project, description and avatar; one not started yet with its name. Given a pictureSize, each started one's robot drawn that many pixels square, unless Blob avatars is on; given gestures too, in named parts, with the gesture they make under the pointer.",
  },
  openIssues: {
    input: z.object({ keys: z.array(coordinatorIdSchema) }),
    output: z.record(z.string(), openIssuesSchema),
    keyTags: (key) => [boardTag(coordinatorIdSchema.parse(key))],
    experimental_description:
      "Each regional manager's open work, keyed by its id: the issues waiting on the user, with why; the issues under way (Verifying, Reviewing, In progress); the parents of listed sub-issues not listed themselves; and the open decisions naming no listed issue.",
  },
});

const shownNoteSchema = z.object({ id: noteIdSchema, visual: z.string().nullable(), details: z.string().nullable() });
const subjectSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("issue"), issueId: issueIdSchema }), z.object({ kind: z.literal("words"), words: z.string() })]) satisfies z.ZodType<Subject>;
const updateSchema = shownNoteSchema.extend({ summary: z.string(), at: z.number(), opensAt: z.number().int().optional() });
const newsRowSchema = z.object({ about: subjectSchema.nullable(), latest: updateSchema, earlier: z.array(updateSchema) });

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

export const privateContract = defineRpcContract({
  primaryHost: {
    input: z.object({}),
    output: z.object({ hostId: z.string().nullable() }),
  },
  createCoordinator: {
    input: z.object({ profile: newProfileSchema }),
    output: z.object({ coordinatorId: coordinatorIdSchema }),
  },
  startCoordinator: {
    input: z.object({ coordinatorId: coordinatorIdSchema, request: composerRequestSchema }),
    output: z.object({ threadId: z.string() }),
  },
  setProfile: {
    input: z.object({ coordinatorId: coordinatorIdSchema, profile: profileSchema }),
    output: z.object({}),
  },
  deleteCoordinator: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: z.object({}),
  },
  setChat: {
    input: z.object({ coordinatorId: coordinatorIdSchema, on: z.boolean() }),
    output: z.object({ threadId: z.string() }),
  },
  board: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: boardSchema,
    tags: ({ coordinatorId }) => [boardTag(coordinatorId)],
  },
  issueFeed: {
    input: z.object({ coordinatorId: coordinatorIdSchema, issueId: issueIdSchema }),
    output: issueFeedSchema,
    tags: ({ coordinatorId, issueId }) => [issueTag(coordinatorId, issueId)],
  },
  roundBodies: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(z.string(), roundBodySchema.nullable()),
    keyTags: (key) => {
      const named = parseRoundBodyKey(key);
      return named === null ? [] : [issueTag(named.coordinatorId, named.issueId)];
    },
  },
  commentIssue: {
    input: z.object({ coordinatorId: coordinatorIdSchema, issueId: issueIdSchema, text: commentTextSchema, replyTo: commentIdSchema.nullable(), submission: submissionIdSchema }),
    output: z.object({ commentId: commentIdSchema }),
  },
  setVerify: {
    input: z.object({ coordinatorId: coordinatorIdSchema, verify: z.boolean() }),
    output: z.object({}),
  },
  settings: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: settingsSchema,
    tags: ({ coordinatorId }) => [settingsTag(coordinatorId)],
  },
  setCompactAt: {
    input: z.object({ coordinatorId: coordinatorIdSchema, compactAt: compactAtSchema.nullable() }),
    output: z.object({}),
  },
  setShowEmptyStatuses: {
    input: z.object({ coordinatorId: coordinatorIdSchema, show: z.boolean() }),
    output: z.object({}),
  },
  showQuestion: {
    input: z.object({ coordinatorId: coordinatorIdSchema, decisionId: decisionIdSchema }),
    output: z.object({}),
  },
  answerDecision: {
    input: z.object({ coordinatorId: coordinatorIdSchema, decisionId: decisionIdSchema, answer: answerSchema }),
    output: z.object({}),
  },
  needsYou: {
    input: z.object({ keys: z.array(coordinatorIdSchema) }),
    output: z.record(z.string(), needsYouSchema),
    keyTags: (key) => [boardTag(coordinatorIdSchema.parse(key))],
  },
  memoryList: {
    input: z.object({ coordinatorId: coordinatorIdSchema }),
    output: z.object({ files: z.array(memoryEntrySchema) }),
    tags: memoryTags,
  },
  memoryRead: {
    input: z.object({ coordinatorId: coordinatorIdSchema, file: memoryFileSchema }),
    output: memorySnapshotSchema,
    tags: memoryTags,
  },
  memoryWrite: {
    input: z.object({ coordinatorId: coordinatorIdSchema, file: memoryFileSchema, content: memoryContentSchema, baseVersion: memoryVersionSchema }),
    output: writeOutcomeSchema,
  },
  chatNotes: {
    input: z.object({ ids: z.array(noteIdSchema).min(1).max(500) }),
    output: chatNotesSchema.nullable(),
    tags: ({ ids }) => ids.map(noteTag),
  },
  workTurnOfMessage: {
    input: z.object({ threadId: z.string().min(1), messageSeq: z.number().int() }),
    output: z.object({ workThreadId: z.string(), messageSeq: z.number().int().nullable() }).nullable(),
  },
  openAttachment: {
    input: z.object({ coordinatorId: coordinatorIdSchema, id: attachmentIdSchema }),
    output: z.object({ threadId: z.string(), path: z.string() }),
  },
});

export const coordinatorContract = { ...publishedContract, ...privateContract };
