import type { IssueFeed } from "../../../../contract.ts";
import type { AgentId } from "../../../../model/agent/agent.ts";
import type { CommentAuthor } from "../../../../model/feed/comment.ts";
import { STATUS_LABELS, type IssueStatus } from "../../../../model/issue/status.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { ManagerAvatar } from "../../../profile/avatar/manager-avatar.tsx";
import { useManager } from "../../../profile/use-manager.ts";
import { shortTime } from "../../../ui/time.ts";
import { StatusGlyph } from "../../issue/status-glyph.tsx";
import { ThreadLink } from "../../issue/thread-link.tsx";

export type FeedAgents = IssueFeed["agents"];

export function AgentName({ agentId, agents }: { agentId: AgentId; agents: FeedAgents }) {
  return <ThreadLink name={agentId} threadId={agents.find(({ id }) => id === agentId)?.threadId ?? null} />;
}

export function ManagerName({ coordinatorId }: { coordinatorId: CoordinatorId }) {
  const profile = useManager(coordinatorId)?.profile ?? null;
  if (profile === null) return <span className="rmi-actor">Regional manager</span>;
  return (
    <span className="rmi-manager">
      <ManagerAvatar avatar={profile.avatar} size="xs" />
      <span className="rmi-actor">{profile.name}</span>
    </span>
  );
}

export const When = ({ at }: { at: number }) => (
  <time className="rmi-when" dateTime={new Date(at).toISOString()}>
    {shortTime(at)}
  </time>
);

export function MovedTo({ status }: { status: IssueStatus | null }) {
  if (status === null) return null;
  return (
    <>
      {" · "}
      <Status status={status} />
    </>
  );
}

const Status = ({ status }: { status: IssueStatus }) => (
  <span className="rmi-status">
    <StatusGlyph status={status} /> <span aria-hidden>{STATUS_LABELS[status]}</span>
  </span>
);

export function Who({ author, coordinatorId, agents }: { author: CommentAuthor; coordinatorId: CoordinatorId; agents: FeedAgents }) {
  switch (author.kind) {
    case "user":
      return <span className="rmi-actor">You </span>;
    case "manager":
      return (
        <>
          <ManagerName coordinatorId={coordinatorId} />{" "}
        </>
      );
    case "agent":
      return (
        <>
          <AgentName agentId={author.agentId} agents={agents} />{" "}
        </>
      );
    default:
      author satisfies never;
      return null;
  }
}
