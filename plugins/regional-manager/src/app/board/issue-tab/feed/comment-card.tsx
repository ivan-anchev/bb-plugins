import type { CommentId } from "../../../../model/feed/comment-id.ts";
import { firstLine, type Comment } from "../../../../model/feed/comment.ts";
import type { Entry } from "../../../../model/feed/entry.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { AVATAR_HOST } from "../../../profile/avatar/avatar-host.ts";
import { useManagerName } from "../../../profile/use-manager.ts";
import { TabMarkdown } from "../../../ui/tab-markdown/tab-markdown.tsx";
import { When, Who, type FeedAgents } from "./byline.tsx";
import { Clamp } from "./clamp.tsx";

type CommentCardProps = {
  coordinatorId: CoordinatorId;
  entry: Extract<Entry, { kind: "comment" }>;
  answered: Comment | null;
  agents: FeedAgents;
};

export function CommentCard({ coordinatorId, entry, answered, agents }: CommentCardProps) {
  const { comment } = entry;
  return (
    <article className="rmi-decision" aria-label={`Comment ${comment.id}`}>
      <p {...AVATAR_HOST} className="rmi-decision-head">
        <Who author={comment.author} coordinatorId={coordinatorId} agents={agents} />
        {comment.replyTo === null ? "commented" : `replied to ${comment.replyTo}`} <When at={comment.at} />
        <span className="rmi-decision-id">{comment.id}</span>
      </p>
      {answered !== null && <p className="rmi-comment-quote">{firstLine(answered.text)}</p>}
      <Clamp lines={3} className="rmi-decision-text">
        <TabMarkdown text={comment.text} />
      </Clamp>
      {comment.author.kind === "user" && <SentTo coordinatorId={coordinatorId} />}
    </article>
  );
}

export function SendingCard({ text, commentId }: { text: string; commentId: CommentId | null }) {
  return (
    <article className="rmi-decision" aria-label="Your comment">
      <p className="rmi-decision-head">
        <span className="rmi-actor">You</span> commented
      </p>
      <div className="rmi-decision-text">
        <TabMarkdown text={text} />
      </div>
      <p role="status" className="rmi-verdict-meta">
        {commentId === null ? "Sending…" : `Sent as ${commentId}`}
      </p>
    </article>
  );
}

function SentTo({ coordinatorId }: { coordinatorId: CoordinatorId }) {
  return <p className="rmi-verdict-meta">Sent to {useManagerName(coordinatorId)}</p>;
}
