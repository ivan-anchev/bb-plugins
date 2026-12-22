import type { PluginLogger, PluginThreadEventName } from "@get-bb/plugin-sdk";
import { messageOf } from "../../../error-text.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { FactsBb } from "../../issues/views/issue-facts.ts";
import type { Store } from "../../store/store.ts";
import type { Verify } from "../../verify/verify.ts";
import type { Agents } from "../agents.ts";
import { threadsById, type ListBb } from "../threads.ts";
import { holderOfThread, type ThreadRef } from "./holder.ts";

const AGENT_THREAD_EVENTS = [
  "thread.active",
  "thread.idle",
  "thread.failed",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
] as const satisfies readonly PluginThreadEventName[];

const THREAD_NOW_EVENT = "experimental_thread.events";

const ASKED_EVENT = "interaction.pending";

type ThreadEvent = { thread: ThreadRef };

type BoardThread = Awaited<ReturnType<FactsBb["sdk"]["threads"]["list"]>>[number];

type ShownOnBoard = Omit<BoardThread, "id">;

const shownOnBoard = ({ status, hasPendingInteraction, environmentBranchName, archivedAt, deletedAt }: BoardThread): ShownOnBoard => ({ status, hasPendingInteraction, environmentBranchName, archivedAt, deletedAt });

type EventsBb = ListBb<BoardThread> & {
  pluginId: string;
  log: Pick<PluginLogger, "warn">;
  events: {
    on(event: (typeof AGENT_THREAD_EVENTS)[number] | typeof THREAD_NOW_EVENT | typeof ASKED_EVENT, handler: (payload: ThreadEvent) => void | Promise<void>): void;
  };
};

type Deps = {
  store: Pick<Store, "roleOfThread" | "agent">;
  agents: Pick<Agents, "archived" | "deleted" | "remove">;
  verify: Pick<Verify, "lookAgain">;
  onChange(id: CoordinatorId): void;
  refreshBoard(id: CoordinatorId): void;
  refreshIssue(id: CoordinatorId, issueId: IssueId): void;
};

export function forwardThreadEvents(bb: EventsBb, { store, agents, verify, onChange, refreshBoard, refreshIssue }: Deps): { forget(id: CoordinatorId): void } {
  const roleOf = ({ thread }: ThreadEvent) => (thread.originPluginId === bb.pluginId ? store.roleOfThread(thread.id) : null);

  const ofAgent =
    (then: (id: CoordinatorId, payload: ThreadEvent) => void) =>
    (payload: ThreadEvent) => {
      const role = roleOf(payload);
      if (role?.kind === "agent") then(role.coordinatorId, payload);
    };
  const shownSeen = new Map<CoordinatorId, Map<string, string>>();

  async function showsSomethingNew(id: CoordinatorId, threadId: string): Promise<boolean> {
    const listed = (await threadsById(bb, [threadId])).get(threadId);
    const shown = JSON.stringify(listed === undefined ? null : shownOnBoard(listed));
    const seen = shownSeen.get(id) ?? new Map<string, string>();
    if (seen.get(threadId) === shown) return false;
    shownSeen.set(id, seen.set(threadId, shown));
    return true;
  }

  const unread = (threadId: string) => (error: unknown) => bb.log.warn(`Could not read what ${threadId} shows on the board; its next event reads it again: ${messageOf(error)}`);

  for (const event of AGENT_THREAD_EVENTS) {
    bb.events.on(
      event,
      ofAgent((id, { thread }) => {
        onChange(id);
        void showsSomethingNew(id, thread.id).catch(unread(thread.id));
      }),
    );
  }

  bb.events.on(
    ASKED_EVENT,
    ofAgent((id, { thread }) => void showsSomethingNew(id, thread.id).catch(unread(thread.id))),
  );

  bb.events.on(
    THREAD_NOW_EVENT,
    ofAgent((id, { thread }) => {
      void showsSomethingNew(id, thread.id).then((news) => {
        if (news) onChange(id);
      }, unread(thread.id));
    }),
  );

  const warned = (what: string) => (error: unknown) => bb.log.warn(`Could not ${what}; the next tick tries again: ${messageOf(error)}`);

  bb.events.on("thread.archived", async (payload) => {
    const agent = holderOfThread(bb.pluginId, store, payload.thread);
    if (agent !== null) await agents.archived(agent).catch(warned(`end ${agent.id}, whose thread was archived`));
  });

  bb.events.on("thread.deleted", async (payload) => {
    const role = roleOf(payload);
    if (role?.kind === "coordinator") return agents.remove(role.coordinatorId).catch(warned(`remove ${role.coordinatorId}, whose thread was deleted`));
    const issue = role?.kind === "agent" ? issueOf(payload) : null;
    if (issue !== null) refreshIssue(issue.coordinatorId, issue.issueId);
    const agent = holderOfThread(bb.pluginId, store, payload.thread);
    if (agent !== null) await agents.deleted(agent).catch(warned(`end ${agent.id}, whose thread was deleted`));
  });

  function issueOf(payload: ThreadEvent): { coordinatorId: CoordinatorId; issueId: IssueId } | null {
    const role = roleOf(payload);
    switch (role?.kind) {
      case "agent": {
        const agent = store.agent(role.coordinatorId, role.agentId);
        return agent === null ? null : { coordinatorId: agent.coordinatorId, issueId: agent.issueId };
      }
      case "verifier":
      case "reviewer":
        return { coordinatorId: role.coordinatorId, issueId: role.issueId };
      case "coordinator":
      case "chat":
      case undefined:
        return null;
      default:
        return role satisfies never;
    }
  }

  for (const event of ["thread.idle", "thread.failed"] as const) {
    bb.events.on(event, (payload) => {
      const issue = issueOf(payload);
      if (issue !== null) void verify.lookAgain(issue.coordinatorId, issue.issueId).catch(warned(`look at the checks of ${issue.issueId} again`));
    });
  }

  bb.events.on(ASKED_EVENT, (payload) => {
    const role = roleOf(payload);
    if (role?.kind !== "verifier" && role?.kind !== "reviewer") return;
    const { coordinatorId, issueId, kind } = role;
    refreshBoard(coordinatorId);
    void verify
      .lookAgain(coordinatorId, issueId)
      .catch(warned(`decline what the ${kind} of ${issueId} asked`))
      .finally(() => refreshBoard(coordinatorId));
  });

  return { forget: (id) => void shownSeen.delete(id) };
}
