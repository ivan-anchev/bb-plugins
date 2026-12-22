import { experimental_useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useId, useSyncExternalStore, type KeyboardEvent } from "react";
import { coordinatorContract as contract } from "../../../../contract.ts";
import { MAX_ANSWER_CHARS } from "../../../../model/decision.ts";
import { z } from "zod";
import type { CommentId } from "../../../../model/feed/comment-id.ts";
import { commentTextSchema, submissionIdSchema, type SubmissionId } from "../../../../model/feed/comment.ts";
import type { IssueId } from "../../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { useManagerName } from "../../../profile/use-manager.ts";
import { Button } from "../../../ui/button.tsx";
import { GrowingTextarea } from "../../../ui/growing-textarea.tsx";
import { useHoldEscape } from "../../../ui/hold-escape.ts";
import { readStored, useStored, writeStored } from "../../../ui/stored.ts";
import { answerDraftSchema } from "../../answer-draft.ts";
import { SendingCard } from "./comment-card.tsx";

type CommentComposerProps = {
  coordinatorId: CoordinatorId;
  issueId: IssueId;
  posted: ReadonlyMap<CommentId, unknown>;
};

export function CommentComposer({ coordinatorId, issueId, posted }: CommentComposerProps) {
  const ids = useId();
  const manager = useManagerName(coordinatorId);
  const key = commentDraftKeyOf(coordinatorId, issueId);
  const typed = useStored(localStorage, key, answerDraftSchema);
  const draft = typed.value ?? "";
  const { post, send } = usePost(coordinatorId, issueId, key, (sentDraft) => typed.update((current) => (current === sentDraft ? null : current)));
  useHoldEscape(draft !== "");

  const sending = post?.kind === "sending";

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send(draft);
  }

  return (
    <div className="rmi-composer">
      {post?.kind === "sending" && <SendingCard text={post.text} commentId={null} />}
      {post?.kind === "sent" && !posted.has(post.commentId) && <SendingCard text={post.text} commentId={post.commentId} />}
      <form
        aria-label={`Comment on ${issueId}`}
        onSubmit={(event) => {
          event.preventDefault();
          send(draft);
        }}
      >
        <label htmlFor={`${ids}-field`} className="sr-only">
          Comment on {issueId}
        </label>
        <GrowingTextarea
          id={`${ids}-field`}
          value={draft}
          onChange={(event) => typed.store(event.target.value === "" ? null : event.target.value)}
          onKeyDown={onKeyDown}
          readOnly={sending}
          maxLength={MAX_ANSWER_CHARS}
          placeholder={`Comment on ${issueId}`}
          aria-describedby={`${ids}-hint`}
        />
        <div className="rmi-composer-foot">
          <p id={`${ids}-hint`} className="rmi-composer-hint">
            Goes to {manager} · {SEND_KEYS} sends
          </p>
          <Button type="submit" variant="default" size="sm" aria-disabled={sending || draft.trim() === ""}>
            Comment
          </Button>
        </div>
        {post?.kind === "failed" && (
          <p role="alert" className="rmi-decision-error">
            Could not post your comment: {post.error}
          </p>
        )}
      </form>
    </div>
  );
}

const commentDraftKeyOf = (coordinatorId: CoordinatorId, issueId: IssueId): string => `coordinator-issue-comment:${coordinatorId}:${issueId}`;

const SEND_KEYS = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘↵" : "Ctrl+↵";

type Post = { kind: "sending"; text: string } | { kind: "sent"; text: string; commentId: CommentId } | { kind: "failed"; error: string };

const postByKey = new Map<string, Post>();
const postListeners = new Set<() => void>();

function setPost(key: string, post: Post): void {
  postByKey.set(key, post);
  for (const listener of postListeners) listener();
}

function subscribePost(listener: () => void): () => void {
  postListeners.add(listener);
  return () => postListeners.delete(listener);
}

function usePost(coordinatorId: CoordinatorId, issueId: IssueId, key: string, taken: (draft: string) => void) {
  const save = experimental_useRpcMutation({ contract, method: "commentIssue" });
  const post = useSyncExternalStore(subscribePost, () => postByKey.get(key) ?? null);

  function send(draft: string): void {
    const text = draft.trim();
    if (postByKey.get(key)?.kind === "sending" || text === "") return;
    const submission = submissionFor(key, text);
    setPost(key, { kind: "sending", text });
    save.mutate({ coordinatorId, issueId, text, replyTo: null, submission }).then(
      ({ commentId }) => {
        setPost(key, { kind: "sent", text, commentId });
        taken(draft);
        dropSubmission(key, submission);
      },
      (error: Error) => setPost(key, { kind: "failed", error: error.message }),
    );
  }

  return { post, send };
}

const keptSubmissionSchema = z.object({ submission: submissionIdSchema, text: commentTextSchema });

const submissionKeyOf = (key: string): string => `${key}:submission`;

function submissionFor(key: string, text: string): SubmissionId {
  const kept = readStored(localStorage, submissionKeyOf(key), keptSubmissionSchema);
  if (kept?.text === text) return kept.submission;
  const submission = submissionIdSchema.parse(Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(""));
  writeStored(localStorage, submissionKeyOf(key), { submission, text });
  return submission;
}

function dropSubmission(key: string, submission: SubmissionId): void {
  if (readStored(localStorage, submissionKeyOf(key), keptSubmissionSchema)?.submission === submission) writeStored(localStorage, submissionKeyOf(key), null);
}
