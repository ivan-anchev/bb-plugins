// The one path that creates role threads: mint a ticket, spawn with it in the thread's metadata,
// then bind the thread id to it. Binding happens twice, on bb's spawn answer and on the thread's
// `thread.created` event, through the same idempotent bindTicket: whichever comes first binds, so
// a spawn answer that never arrives still leaves the thread its role.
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

// The parts of bb spawning uses, as narrow as the code reads them.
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

/** What a child thread is spawned with, beyond its ticket: its regional manager, its parent thread, its title, where it runs, what it runs on and its first message. */
type ChildRequest = {
  coordinator: Coordinator;
  parentThreadId: string;
  title: string;
  environment: NonNullable<SpawnArgs["environment"]>;
  execution: Execution;
  prompt: string;
};

/** What a manager's chat is spawned with, beyond its ticket: its project, its title, its desk, the model and level its picker starts on, its first message, and when that is sent (none: now). */
type ChatRequest = { projectId: string; title: string; deskId: string; model: string; reasoningLevel: string; input: PromptInputs; sendAt?: number };

/** What a verifier or a reviewer is spawned for: one check of an issue. */
export type CheckerRequest = ChildRequest & { role: CheckerRole };

// why auto: an agent works unattended, and a permission prompt on every edit would hold it until
// the user answers. The regional manager starts with auto for the same reason, and so do a
// verifier, which runs the agent's tests, and a reviewer, which runs what CREW.md names.
const CHILD_PERMISSION_MODE = "auto";
/** How many of the plugin's top-level threads one list asks bb for. */
const THREADS_PER_PAGE = 100;

export type Spawner = ReturnType<typeof createSpawner>;

export function createSpawner(bb: SpawnBb, store: SpawnStore, memory: MemoryRoot, onBound: (role: Role) => void) {
  function bind(ticket: string, threadId: string): void {
    const role = store.bindTicket(ticket, threadId, Date.now());
    if (role !== null) onBound(role);
  }

  /** Binds the thread to the ticket its metadata carries, if any. why the read: bb's events carry no metadata. */
  async function bindByMetadata(threadId: string): Promise<void> {
    const ticket = ticketIn(await bb.sdk.threads.getPluginMetadata({ threadId }));
    if (ticket !== null) bind(ticket, threadId);
  }

  // why skipped before the read: a thread another plugin or a client made can't hold one of this plugin's tickets.
  bb.events.on("thread.created", async ({ thread }) => {
    if (thread.originPluginId === bb.pluginId) await bindByMetadata(thread.id);
  });

  /**
   * The top-level thread, a regional manager's or its chat's, an earlier call spawned under `ticket`
   * without binding it: bb made it, but its answer and its thread.created were both lost. null:
   * there is none. why the plugin's top-level threads: a regional manager's and a chat are the only
   * kinds with no parent; why not archived ones: bb lists them unless asked not to, and a thread the
   * user archived is no start to answer with. why pages: bb lists a page at a time, and a page
   * shorter than asked is its last.
   */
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

  /** A child of a thread of the regional manager's: the manager's work thread owns its lifecycle, and the plugin, not bb, reports on it. */
  function spawnChild(ticket: string, { coordinator, parentThreadId, title, environment, execution, prompt }: ChildRequest, settings: Pick<SpawnArgs, "visibility" | "serviceTier"> = {}): Promise<string> {
    return spawnWith(ticket, {
      projectId: coordinator.projectId,
      title,
      parentThreadId,
      // why the work thread: archiving or deleting the regional manager takes its agents and verifiers with it, and a manager's chat can be
      // turned off, when the chat is archived and its agents move back under the work thread (chat/lifecycle/chats.ts).
      lifecycleOwnerThreadId: coordinator.workThreadId,
      // why off: bb's own report cuts an answer at 4,000 characters, and an agent must not be woken by
      // its verifier; the plugin owns wakes.
      parentNotifications: "off",
      ...settings,
      ...execution,
      permissionMode: CHILD_PERMISSION_MODE,
      environment,
      prompt,
    });
  }

  return {
    /**
     * Starts a regional manager not started yet from bb's composer on its page, on what the composer
     * shows, under the ticket it was created with, titled with its name, in one visible thread: on a
     * provider with no desk, so with no chat; the request's text is its first message and its GOAL.md, which a spawn bb refuses takes back. Its project, the issue key taken from the project's name
     * (issue-key.ts), and its seeded memory exist before the spawn, so its first session and first
     * tool call find them. A thread an earlier start spawned but never bound is
     * bound and answered with instead, its GOAL.md left as that start wrote it. Returns its thread;
     * rejects as bb's project read or spawn does. Callers run one start of a regional manager at a time (manager-rpc.ts).
     */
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
        // why taken back: bb made no thread, so the manager isn't started, and its next start, on any provider, is the goal; why only one bb refused: after a lost answer the thread bb may have made reads this goal.
        if (seeded !== null && spawnRefused(error)) files.remove(GOAL_FILE, seeded);
        throw error;
      }
    },

    /**
     * Starts the work thread of a regional manager started in a chat, as the chat passes on its first
     * message, `input`: under the ticket it was created with, hidden behind the chat, titled with its
     * name, on the composer's choices kept from its start, the model and level the chat's picker sent
     * it on in their place when it names them; `input` is its first message and its GOAL.md, unless
     * an earlier start bb refused already wrote one, which the Board may have edited since. One an
     * earlier call spawned but never bound is bound and answered with instead. Returns its thread;
     * rejects as bb's spawn does, or when the manager has no work thread to start.
     */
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

    /**
     * Spawns the regional manager's chat under its chat ticket, on its desk, titled `title`, on the
     * model and reasoning level of its work thread: a top-level thread the user opens, whose first
     * message is `input`, which the relay answers and never passes on (chat/relay/forward.ts): the goal the
     * user started the manager with, or the plugin's own line, shown to nobody. A chat an earlier call
     * spawned but never bound is bound and answered with instead. Returns its thread; rejects as bb's
     * spawn does. `sendAt`: bb holds that first message until then, as a start scheduled for later.
     */
    async chat(ticket: string, { projectId, title, deskId, model, reasoningLevel, input, sendAt }: ChatRequest): Promise<string> {
      const earlier = await unboundTopLevelThread(ticket);
      if (earlier !== null) {
        bind(ticket, earlier);
        return earlier;
      }
      return spawnWith(ticket, { projectId, title, providerId: deskId, model, reasoningLevel, permissionMode: "auto", environment: { type: "project-default" }, input: [...input], ...(sendAt === undefined ? {} : { sendAt }) });
    },

    /** Binds a thread the plugin spawned to the ticket in its metadata, before bb's spawn answer does: a chat's first turn can come first. */
    bindByMetadata,

    /**
     * Deletes the top-level thread an earlier call spawned under `ticket` without binding it, if bb
     * made one: a start sent again on another provider takes the ticket back, and the thread would
     * stay in the sidebar with no manager. Rejects as bb's list or delete does.
     */
    async discardUnbound(ticket: string): Promise<void> {
      const earlier = await unboundTopLevelThread(ticket);
      if (earlier !== null) await bb.sdk.threads.delete({ threadId: earlier, childThreadsConfirmed: true });
    },

    /**
     * Spawns an agent's thread under the ticket it was inserted with, as a child of the thread the user
     * opens its regional manager in (its chat, or its own thread while it has none), so bb's sidebar
     * nests it there, owned by the manager's work thread, on the execution resolved for it, and on `serviceTier` when it inherits its manager's
     * (null: bb's default). Returns its thread; rejects as bb's spawn does.
     */
    agent(ticket: string, { serviceTier, ...request }: Omit<ChildRequest, "parentThreadId"> & { serviceTier: SpawnArgs["serviceTier"] | null }): Promise<string> {
      return spawnChild(ticket, { ...request, parentThreadId: request.coordinator.threadId }, serviceTier === null ? {} : { serviceTier });
    },

    /**
     * Spawns a hidden verifier or reviewer for a check, as the request says: a handoff's, a child of
     * the agent's thread in the agent's environment, so it reads the very tree the agent committed
     * in; a final check's verifier, a child of the regional manager's thread in a fresh worktree. Its
     * check, or its review, starts running when its ticket binds. Returns its thread.
     */
    checker({ role, ...request }: CheckerRequest): Promise<string> {
      const ticket = randomUUID();
      store.insertCheckerTicket(ticket, role, Date.now());
      // why hidden: the board links it; it would only crowd the sidebar.
      return spawnChild(ticket, request, { visibility: "hidden" });
    },
  };
}

/** The ticket a thread's metadata carries; null for none of this plugin's. */
function ticketIn(metadata: unknown): string | null {
  const parsed = ticketMetadataSchema.safeParse(metadata);
  return parsed.success ? parsed.data.ticket : null;
}

/** bb's answer refusing a call, with its status: nothing was made (BbHttpError, bb's SDK). A transport failure has none. */
const bbRefusalSchema = z.object({ status: z.number() });

/** Whether bb answered a spawn no, so it made no thread; false for a failure with no answer, as a lost one, after which bb may have made it. */
export const spawnRefused = (error: unknown): boolean => bbRefusalSchema.safeParse(error).success;
