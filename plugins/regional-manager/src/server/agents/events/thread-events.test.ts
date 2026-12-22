import assert from "node:assert/strict";
import { test } from "node:test";
import { agentIdSchema, type Agent } from "../../../model/agent/agent.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import type { HolderThread } from "../../../model/issue/status.ts";
import { coordinatorIdSchema, type CoordinatorId, type Role } from "../../../model/role.ts";
import { settled } from "../../testing/helpers.ts";
import { forwardThreadEvents } from "./thread-events.ts";

const PLUGIN_ID = "regional-manager";
const [MANAGER, OTHER_MANAGER] = [coordinatorIdSchema.parse("00000000-0000-4000-8000-000000000001"), coordinatorIdSchema.parse("00000000-0000-4000-8000-000000000002")];

type Payload = { thread: { id: string; originPluginId: string | null } };

type ListedThread = { id: string; status: HolderThread["status"]; hasPendingInteraction: boolean; environmentBranchName: string | null; archivedAt: number | null; deletedAt: number | null };

const ENDED_A1: Agent = {
  id: agentIdSchema.parse("a1"),
  coordinatorId: MANAGER,
  issueId: issueIdSchema.parse("WEB-1"),
  placement: { kind: "worktree" },
  base: { kind: "default" },
  execution: { providerId: "codex", model: "gpt-5.4", reasoningLevel: "medium" },
  threadId: "a1",
  checkout: { environmentId: null, branch: null, head: null },
  fixRounds: 0,
  startedAt: 1_000,
  ended: { how: "stopped", at: 2_000, left: null },
};

const working = (id: string): ListedThread => ({ id, status: "active", hasPendingInteraction: false, environmentBranchName: null, archivedAt: null, deletedAt: null });

function forwarded() {
  const handlers = new Map<string, ((payload: Payload) => void | Promise<void>)[]>();
  const calls: string[] = [];
  const warnings: string[] = [];
  const threads = new Map<string, ListedThread>([
    ["a1", working("a1")],
    ["b1", working("b1")],
  ]);
  const lists = { failing: false };
  const roles = new Map<string, Role>([
    ["a1", { kind: "agent", coordinatorId: MANAGER, agentId: agentIdSchema.parse("a1") }],
    ["b1", { kind: "agent", coordinatorId: OTHER_MANAGER, agentId: agentIdSchema.parse("a1") }],
  ]);
  const forwarding = forwardThreadEvents(
    {
      pluginId: PLUGIN_ID,
      log: { warn: (warning) => void warnings.push(warning) },
      events: { on: (event: string, handler: (payload: Payload) => void | Promise<void>) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]) },
      sdk: {
        threads: {
          async list({ threadIds }) {
            if (lists.failing) throw new Error("bb is restarting");
            return threadIds.flatMap((id) => {
              const thread = threads.get(id);
              return thread === undefined ? [] : [{ ...thread }];
            });
          },
        },
      },
    },
    {
      store: { roleOfThread: (threadId) => roles.get(threadId) ?? null, agent: (id, agentId) => (id === MANAGER && agentId === "a1" ? ENDED_A1 : null) },
      agents: { archived: async () => undefined, deleted: async () => undefined, remove: async () => undefined },
      verify: { lookAgain: async () => undefined },
      onChange: (id: CoordinatorId) => void calls.push(`change ${id === MANAGER ? "manager" : "other"}`),
      refreshBoard: (id: CoordinatorId) => void calls.push(`board ${id === MANAGER ? "manager" : "other"}`),
      refreshIssue: (id: CoordinatorId, issueId) => void calls.push(`issue ${id === MANAGER ? "manager" : "other"} ${issueId}`),
    },
  );
  const emit = async (event: string, threadId: string) => {
    handlers.get(event)?.forEach((handler) => void handler({ thread: { id: threadId, originPluginId: PLUGIN_ID } }));
    await settled();
  };
  const thread = (id: string): ListedThread => threads.get(id) ?? assert.fail(`no thread ${id}`);
  return {
    forget: forwarding.forget,
    calls,
    warnings,
    thread,
    lists,
    now: (threadId: string) => emit("experimental_thread.events", threadId),
    lifecycle: (threadId: string) => emit("thread.idle", threadId),
    deleted: (threadId: string) => emit("thread.deleted", threadId),
  };
}

test("a streaming agent's thread events refresh nothing while what the board shows of it stays the same", async () => {
  const { calls, now } = forwarded();
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "the first event of a thread is news");

  for (let second = 0; second < 5; second++) await now("a1");
  assert.deepEqual(calls.splice(0), [], "five more seconds of streaming: no board refresh, no change");
});

test("a thread event refreshes the board when its status, a pending question or the branch its pull request is read from changed", async () => {
  const { calls, now, thread } = forwarded();
  await now("a1");
  calls.splice(0);

  thread("a1").hasPendingInteraction = true;
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "a question asked in its thread, its status still active");
  await now("a1");
  assert.deepEqual(calls.splice(0), []);

  thread("a1").hasPendingInteraction = false;
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "the question answered in bb, which announces nothing else");

  thread("a1").environmentBranchName = "bb/web-1-add-retries";
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "a new branch names another pull request");

  thread("a1").status = "idle";
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "a new status");

  thread("a1").archivedAt = 5_000;
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "archived");
});

test("a lifecycle event refreshes the board at once and records what it shows, so the stream event after it refreshes nothing; a forgotten manager's next event is news again", async () => {
  const { forget, calls, now, lifecycle, thread } = forwarded();
  await now("a1");
  await now("b1");
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager", "change other"]);

  thread("a1").status = "idle";
  await lifecycle("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "the turn ended");
  await now("a1");
  assert.deepEqual(calls.splice(0), [], "the first stream event after it shows the same status");

  await lifecycle("a1");
  assert.deepEqual(calls.splice(0), ["change manager"], "a lifecycle event always refreshes: a turn too short for the listing to show still ended");

  forget(MANAGER);
  await now("a1");
  await now("b1");
  assert.deepEqual(calls.splice(0), ["change manager"]);
});

test("a thread bb couldn't list refreshes nothing and warns; its next event reads it again", async () => {
  const { calls, warnings, now, lists } = forwarded();
  lists.failing = true;
  await now("a1");
  assert.deepEqual(calls.splice(0), []);
  assert.deepEqual(warnings, ["Could not read what a1 shows on the board; its next event reads it again: bb is restarting"]);

  lists.failing = false;
  await now("a1");
  assert.deepEqual(calls.splice(0), ["change manager"]);
});

test("an ended agent's thread deleted reads its issue's feed again, as only bb's listing says it is gone; another manager's thread names its own", async () => {
  const { calls, deleted } = forwarded();
  await deleted("a1");
  assert.deepEqual(calls.splice(0).filter((call) => call.startsWith("issue")), ["issue manager WEB-1"]);
  await deleted("b1");
  assert.deepEqual(calls.splice(0).filter((call) => call.startsWith("issue")), [], "b1's agent isn't on record here, so it names no issue");
});
