import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { typedText, type ComposerRequest, type Coordinator } from "../contract.ts";
import type { Execution } from "../model/agent/execution.ts";
import type { PromptInputs } from "../model/chat/prompt-input.ts";
import { issueKeyOf } from "../model/issue/key/issue-key.ts";
import { ticketMetadataSchema, type CheckerRole, type CoordinatorId, type Role } from "../model/role.ts";
import { GOAL_FILE, type MemoryRoot } from "./memory/memory-files.ts";
import type { Store } from "./store/store.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type SpawnArgs = Parameters<Threads["spawn"]>[0];

type SpawnBb = {
  pluginId: string;
  sdk: {
    threads: {
      spawn(args: SpawnArgs): Promise<{ id: string }>;
      getPluginMetadata: Threads["getPluginMetadata"];
      list(args: { originPluginId: string; hasParent: false; archived: false; includeHidden: true; limit: number; offset: number }): Promise<readonly { id: string }[]>;
      delete(args: { threadId: string; childThreadsConfirmed: true }): Promise<unknown>;
    };
    projects: { get(args: { projectId: string }): Promise<{ name: string }> };
  };
  events: { on(event: "thread.created", handler: (payload: { thread: { id: string; originPluginId: string | null } }) => void | Promise<void>): void };
};

type SpawnStore = Pick<Store, "startsOn" | "workToStart" | "insertCheckerTicket" | "bindTicket" | "roleOfThread">;

type ChildRequest = {
  coordinator: Coordinator;
  parentThreadId: string;
  title: string;
  environment: NonNullable<SpawnArgs["environment"]>;
  execution: Execution;
  prompt: string;
};

type ChatRequest = { projectId: string; title: string; deskId: string; model: string; reasoningLevel: string; input: PromptInputs; sendAt?: number };

export type CheckerRequest = ChildRequest & { role: CheckerRole };

const CHILD_PERMISSION_MODE = "auto";
const THREADS_PER_PAGE = 100;

export type Spawner = ReturnType<typeof createSpawner>;

export function createSpawner(bb: SpawnBb, store: SpawnStore, memory: MemoryRoot, onBound: (role: Role) => void) {
  function bind(ticket: string, threadId: string): void {
    const role = store.bindTicket(ticket, threadId, Date.now());
    if (role !== null) onBound(role);
  }

  async function bindByMetadata(threadId: string): Promise<void> {
    const ticket = ticketIn(await bb.sdk.threads.getPluginMetadata({ threadId }));
    if (ticket !== null) bind(ticket, threadId);
  }

  bb.events.on("thread.created", async ({ thread }) => {
    if (thread.originPluginId === bb.pluginId) await bindByMetadata(thread.id);
  });

  async function unboundTopLevelThread(ticket: string): Promise<string | null> {
    for (let offset = 0; ; offset += THREADS_PER_PAGE) {
      const page = await bb.sdk.threads.list({ originPluginId: bb.pluginId, hasParent: false, archived: false, includeHidden: true, limit: THREADS_PER_PAGE, offset });
      for (const { id } of page) {
        if (store.roleOfThread(id) === null && ticketIn(await bb.sdk.threads.getPluginMetadata({ threadId: id })) === ticket) return id;
      }
      if (page.length < THREADS_PER_PAGE) return null;
    }
  }

  async function spawnWith(ticket: string, args: SpawnArgs): Promise<string> {
    const thread = await bb.sdk.threads.spawn({ ...args, pluginMetadata: { ticket } });
    bind(ticket, thread.id);
    return thread.id;
  }

  function spawnChild(ticket: string, { coordinator, parentThreadId, title, environment, execution, prompt }: ChildRequest, settings: Pick<SpawnArgs, "visibility" | "serviceTier"> = {}): Promise<string> {
    return spawnWith(ticket, {
      projectId: coordinator.projectId,
      title,
      parentThreadId,
      lifecycleOwnerThreadId: coordinator.workThreadId,
      parentNotifications: "off",
      ...settings,
      ...execution,
      permissionMode: CHILD_PERMISSION_MODE,
      environment,
      prompt,
    });
  }

  return {
    async coordinator(id: CoordinatorId, { ticket, name }: { ticket: string; name: string }, request: ComposerRequest): Promise<string> {
      const earlier = await unboundTopLevelThread(ticket);
      if (earlier !== null) {
        bind(ticket, earlier);
        return earlier;
      }
      const project = await bb.sdk.projects.get({ projectId: request.projectId });
      store.startsOn(id, request.projectId, issueKeyOf(project.name));
      const files = memory.of(id);
      const seeded = files.seed(typedText(request));
      try {
        return await spawnWith(ticket, { ...request, title: name, visibility: "visible" });
      } catch (error) {
        if (seeded !== null && spawnRefused(error)) files.remove(GOAL_FILE, seeded);
        throw error;
      }
    },

    async work(id: CoordinatorId, input: PromptInputs, pick: { model?: string; reasoningLevel?: string }): Promise<string> {
      const start = store.workToStart(id);
      if (start === null) throw new Error(`${id} has no work thread to start: it isn't a manager started in a chat that has none yet.`);
      const earlier = await unboundTopLevelThread(start.ticket);
      if (earlier !== null) {
        bind(start.ticket, earlier);
        return earlier;
      }
      memory.of(id).seed(typedText({ input }));
      const picked = pick.model === undefined ? {} : { model: pick.model, ...(pick.reasoningLevel === undefined ? {} : { reasoningLevel: pick.reasoningLevel }) };
      return spawnWith(start.ticket, { ...start.choices, ...picked, title: start.name, visibility: "hidden", input: [...input] });
    },

    async chat(ticket: string, { projectId, title, deskId, model, reasoningLevel, input, sendAt }: ChatRequest): Promise<string> {
      const earlier = await unboundTopLevelThread(ticket);
      if (earlier !== null) {
        bind(ticket, earlier);
        return earlier;
      }
      return spawnWith(ticket, { projectId, title, providerId: deskId, model, reasoningLevel, permissionMode: "auto", environment: { type: "project-default" }, input: [...input], ...(sendAt === undefined ? {} : { sendAt }) });
    },

    bindByMetadata,

    async discardUnbound(ticket: string): Promise<void> {
      const earlier = await unboundTopLevelThread(ticket);
      if (earlier !== null) await bb.sdk.threads.delete({ threadId: earlier, childThreadsConfirmed: true });
    },

    agent(ticket: string, { serviceTier, ...request }: Omit<ChildRequest, "parentThreadId"> & { serviceTier: SpawnArgs["serviceTier"] | null }): Promise<string> {
      return spawnChild(ticket, { ...request, parentThreadId: request.coordinator.threadId }, serviceTier === null ? {} : { serviceTier });
    },

    checker({ role, ...request }: CheckerRequest): Promise<string> {
      const ticket = randomUUID();
      store.insertCheckerTicket(ticket, role, Date.now());
      return spawnChild(ticket, request, { visibility: "hidden" });
    },
  };
}

function ticketIn(metadata: unknown): string | null {
  const parsed = ticketMetadataSchema.safeParse(metadata);
  return parsed.success ? parsed.data.ticket : null;
}

const bbRefusalSchema = z.object({ status: z.number() });

export const spawnRefused = (error: unknown): boolean => bbRefusalSchema.safeParse(error).success;
