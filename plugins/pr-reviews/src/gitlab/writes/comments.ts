// The comments a reader writes on a merge request: on lines or a file, a reply in a thread, or on the
// conversation, posted at once or added to their pending review as GitLab drafts. Every text passes
// the quick-action rule before anything runs, and a note on the diff is placed on the diff GitLab
// holds now, only while its head is still the one the reader commented on.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { CommentRequest } from "../../comments/comment-schema.ts";
import type { ReplyRequest } from "../../comments/plan-comment.ts";
import { parsePrDiff } from "../../diff/parse-pr-diff.ts";
import type { Repo } from "../../forge/repo.ts";
import { restEndpoint, type Segment } from "../endpoint.ts";
import { gitlabProject, glabWrite } from "../glab-api.ts";
import { mrSegments, mrWebUrl } from "../merge-request.ts";
import { pinnedDiffOf } from "../pinned-diff.ts";
import { positionOf, type NotePosition } from "./note-position.ts";
import { refuseQuickActions } from "./quick-actions.ts";

/** POST P/discussions: a new thread on lines or a file. Resolves to its first note's page. */
export async function postComment(repo: Repo, number: number, request: CommentRequest): Promise<{ url: string }> {
  refuseQuickActions(request.body);
  const mr = mergeRequest(repo, number);
  const position = await positionOnHead(mr, request);
  const discussion = await glabWrite(mr.host, { method: "POST", endpoint: endpoint(mr, "discussions"), body: { body: request.body, position } }, discussionSchema.parse);
  return { url: noteUrl(mr, discussion.notes[0].id) };
}

/** POST P/discussions/<id>/notes: a reply in the thread `threadId`, a discussion's id. */
export async function postReply(repo: Repo, number: number, { threadId, body }: ReplyRequest): Promise<{ url: string }> {
  refuseQuickActions(body);
  const mr = mergeRequest(repo, number);
  const note = await glabWrite(mr.host, { method: "POST", endpoint: endpoint(mr, "discussions", threadId, "notes"), body: { body } }, noteSchema.parse);
  return { url: noteUrl(mr, note.id) };
}

/** POST P/notes: a comment on the merge request's conversation. */
export async function postConversationComment(repo: Repo, number: number, body: string): Promise<{ url: string }> {
  refuseQuickActions(body);
  const mr = mergeRequest(repo, number);
  const note = await glabWrite(mr.host, { method: "POST", endpoint: endpoint(mr, "notes"), body: { body } }, noteSchema.parse);
  return { url: noteUrl(mr, note.id) };
}

// why no review id: GitLab keeps the reader's drafts on the merge request, and publishes them all together.

/** POST P/draft_notes: a draft on lines or a file, in the reader's pending review. */
export async function addReviewComment(repo: Repo, number: number, request: CommentRequest): Promise<void> {
  refuseQuickActions(request.body);
  const mr = mergeRequest(repo, number);
  const position = await positionOnHead(mr, request);
  await glabWrite(mr.host, { method: "POST", endpoint: endpoint(mr, "draft_notes"), body: { note: request.body, position } }, noteSchema.parse);
}

/** POST P/draft_notes: a drafted reply in the thread `threadId`, a discussion's id. */
export async function addReviewReply(repo: Repo, number: number, threadId: string, body: string): Promise<void> {
  refuseQuickActions(body);
  const mr = mergeRequest(repo, number);
  await glabWrite(mr.host, { method: "POST", endpoint: endpoint(mr, "draft_notes"), body: { note: body, in_reply_to_discussion_id: threadId } }, noteSchema.parse);
}

type MergeRequest = { host: string; path: string; number: number; segments: Segment[] };

function mergeRequest(repo: Repo, number: number): MergeRequest {
  const { host, path } = gitlabProject(repo);
  return { host, path, number, segments: mrSegments(path, number) };
}

const endpoint = (mr: MergeRequest, ...segments: Segment[]) => restEndpoint([...mr.segments, ...segments]);

const noteUrl = ({ host, path, number }: MergeRequest, noteId: number) => `${mrWebUrl(host, path, number)}#note_${noteId}`;

/** Where the note goes on the diff GitLab holds now, refused once a push has moved the head past the one the reader commented on. */
async function positionOnHead(mr: MergeRequest, request: CommentRequest): Promise<NotePosition> {
  const { refs, diff } = await pinnedDiffOf(mr.host, mr.segments);
  if (refs.headSha !== request.commit) throw new Refusal({ code: "conflict", message: "The merge request has new commits. Refresh, then comment." });
  return positionOf(request, parsePrDiff(diff), refs);
}

const noteSchema = z.object({ id: z.number().int() });
const discussionSchema = z.object({ notes: z.array(noteSchema).min(1) });
