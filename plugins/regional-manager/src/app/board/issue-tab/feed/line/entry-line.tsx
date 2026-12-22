import type { ReactNode } from "react";
import type { Entry, RowEntry } from "../../../../../model/feed/entry.ts";
import { STATUS_LABELS } from "../../../../../model/issue/status.ts";
import { PR_CHANGE_WORDS } from "../../../../../model/verdict/pr.ts";
import type { FiledWhen } from "../../../../../model/verdict/rounds/follow-up.ts";
import { PrBadge } from "../../../issue/badges/pr-badge.tsx";
import { AgentName, When, type FeedAgents } from "../byline.tsx";
import { Clamp } from "../clamp.tsx";

type Words = { head: ReactNode; text: string | null };

export function EntryLine({ entry, agents }: { entry: RowEntry; agents: FeedAgents }) {
  const words = wordsOf(entry, agents);
  return words === null ? null : <Line words={words} at={entry.at} />;
}

function Line({ words, at }: { words: Words; at: number }) {
  return (
    <p className="rmi-line">
      {words.head !== null && <span className="rmi-line-head">{words.head}</span>}{" "}
      {words.text !== null && (
        <Clamp lines={1} className="rmi-line-text">
          {words.text}
        </Clamp>
      )}{" "}
      <When at={at} />
    </p>
  );
}

const FILED_WHEN: Record<FiledWhen, string> = { passed: "when it passed", accepted: "when it was accepted as it was" };

const FOLLOW_UP_HOLDS: Record<FiledWhen, string> = {
  passed: "the review findings that held without blocking it",
  accepted: "what was left open when it was accepted as it was",
};

const said = (text: string): Words => ({ head: null, text });

function wordsOf(entry: RowEntry, agents: FeedAgents): Words | null {
  switch (entry.kind) {
    case "moved":
      return said(`Moved to ${STATUS_LABELS[entry.status]}`);
    case "created":
      return said(entry.followUpOf === null ? "Filed" : `Filed as the follow-up of ${entry.followUpOf.issueId}, ${FILED_WHEN[entry.followUpOf.when]}`);
    case "agent-started":
      return {
        head: (
          <>
            Started <AgentName agentId={entry.agentId} agents={agents} />
          </>
        ),
        text: null,
      };
    case "agent-ended":
      return endedWords(entry, agents);
    case "thread":
      return threadWords(entry, agents);
    case "pr":
      return { head: <PrBadge pr={entry.pr} />, text: entry.changes.flatMap((change) => PR_CHANGE_WORDS[change] ?? []).join(", ") };
    case "follow-up":
      return said(`Follow-up ${entry.issueId} filed in Backlog, with ${FOLLOW_UP_HOLDS[entry.when]}`);
    case "unblocked":
      return said(`Unblocked: ${entry.by}, the last of its dependencies, closed`);
    case "logged":
      return said(loggedText(entry.event));
    default:
      entry satisfies never;
      return null;
  }
}

function loggedText(event: Extract<Entry, { kind: "logged" }>["event"]): string {
  switch (event.kind) {
    case "edited":
      return `Edited ${event.fields.join(", ")}`;
    case "rested":
      return `Set to rest in ${STATUS_LABELS[event.rest]}`;
    case "closed":
      return event.as === "canceled" ? "Canceled" : "Accepted as Done";
    case "reopened":
      return "Reopened";
    case "accepted":
      return "Accepted as it is, into In review";
    case "parent-set":
      return event.parentId === null ? "Made top-level" : `Parent set to ${event.parentId}`;
    case "dependency-added":
      return `Now depends on ${event.on}`;
    case "dependency-removed":
      return `No longer depends on ${event.on}`;
    case "reworded":
      return "Reworded a criterion";
    case "log-began":
      return "Edits and status moves are kept from here; verdict times above are as announced or approximate";
    default:
      event satisfies never;
      return "";
  }
}

function endedWords({ agentId, how }: Extract<Entry, { kind: "agent-ended" }>, agents: FeedAgents): Words {
  const agent = <AgentName agentId={agentId} agents={agents} />;
  switch (how) {
    case "stopped":
      return { head: <>Stopped {agent}</>, text: null };
    case "replaced":
      return { head: <>Handed the issue on from {agent}</>, text: null };
    case "archived":
      return { head: <>{agent}'s thread was archived</>, text: null };
    case "deleted":
      return { head: <>{agent}'s thread was deleted</>, text: null };
    case "spawn-failed":
      return { head: <>{agent} never started:</>, text: "bb didn't confirm its thread" };
    default:
      how satisfies never;
      return { head: agent, text: null };
  }
}

function threadWords({ agentId, event }: Extract<Entry, { kind: "thread" }>, agents: FeedAgents): Words {
  const agent = <AgentName agentId={agentId} agents={agents} />;
  switch (event.kind) {
    case "reported-back":
      return { head: <>{agent} ended its turn with no handoff{event.lastAnswer !== null && ":"}</>, text: event.lastAnswer };
    case "answered":
      if (event.lastAnswer === null) return { head: <>{agent} ended its regional manager's errand without an answer, its done handoff standing</>, text: null };
      return { head: <>{agent} answered its regional manager, its done handoff standing:</>, text: event.lastAnswer };
    case "failed":
      return { head: <>{agent} failed{event.error !== null && ":"}</>, text: event.error };
    case "needs-input":
      return { head: <>{agent} asked a person:</>, text: event.question };
    default:
      event satisfies never;
      return { head: agent, text: null };
  }
}
