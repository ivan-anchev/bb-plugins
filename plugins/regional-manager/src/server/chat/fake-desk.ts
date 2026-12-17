// Tests only: bb's side of the plugin's server-placed desks, as strict as bb in what the relay leans
// on. bb starts a desk thread's provider session (threadStart) before its first turn, and drops what
// a desk emits into a thread with none; a turn opens before its items, and nothing lands after its
// boundary until another opens; each message's key is the thread's own; each turn carries the
// model and level the thread's picker holds, which is one the desk lists; and what a test reads is
// a copy, never the live state.
import type {
  experimental_PluginServerBridge as Bridge,
  experimental_PluginServerBridgeHost as Host,
  experimental_PluginServerBridgeTurnStartParams as TurnStart,
  PluginProviderDeclaration,
} from "@get-bb/plugin-sdk";

type Delta = Parameters<Host["emit"]>[1][number];
type Input = TurnStart["input"];

/** A turn of a desk thread as bb shows it: who opened it, the user's messages and the desk's, and how it ended (null: still open). */
export type ShownTurn = {
  by: "user" | "desk";
  user: string[];
  messages: { key: string; text: string }[];
  end: { status: "completed" | "interrupted" | "failed"; error: string | null } | null;
};

/** A model and reasoning level, as the chat's picker holds them; a message bb sends on a model alone has none. */
type Picked = { model: string; reasoningLevel?: string };

/**
 * A desk thread: its session, its turns, the user's messages waiting for the turn the desk opens for
 * them, every request bb sent it, the user's last, which bb's Retry re-submits on the model and level
 * it was sent on, and what its picker holds: what it was spawned on, until the user picks another.
 */
type DeskThread = { deskId: string; session: boolean; attached: boolean; turns: ShownTurn[]; waiting: string[]; openItem: string | null; keys: Set<string>; accepted: Set<string>; lastRequest: { id: string; picked: Picked } | null; picked: Picked };

/** A desk thread's request as bb records it before it calls the desk: its id, the request a retry re-submits, and the message, whole. */
type DeskRequest = { requestId: string; retryOfRequestId?: string; initiator: string; senderThreadId: null; systemMessageKind?: string; input: Input };

/** What the fake bb does as a desk thread's turn opens or ends, or a request reaches it, to keep the thread's status, turns and events. */
type TurnHooks = {
  opened(threadId: string): void;
  ended(threadId: string): void;
  requested(threadId: string, request: DeskRequest): void;
  /** Throws as bb refuses a message to the thread before taking it: archived or deleted. */
  writable(threadId: string): void;
};

export function fakeDesks(hooks: TurnHooks) {
  const bridges = new Map<string, Bridge>();
  /** Each desk's declared reasoning levels: bb refuses a thread on a level its provider doesn't declare. */
  const levels = new Map<string, readonly string[]>();
  const threads = new Map<string, DeskThread>();
  /** Everything bb dropped or refused, as its reportProblem logs it. */
  const problems: string[] = [];
  /** Set `holding` to keep each new desk thread's first turn from its desk, so the thread has no session, until the test calls its release in `held`. */
  const firstTurns: { holding: boolean; held: (() => Promise<void>)[] } = { holding: false, held: [] };
  let requests = 0;

  const deskThread = (threadId: string): DeskThread => {
    const thread = threads.get(threadId);
    if (thread === undefined) throw new Error(`No desk thread ${threadId}`);
    return thread;
  };
  const open = (thread: DeskThread): ShownTurn | null => {
    const last = thread.turns.at(-1);
    return last !== undefined && last.end === null ? last : null;
  };

  function hostOf(deskId: string): Host {
    return {
      emit(threadId, deltas) {
        const thread = threads.get(threadId);
        if (thread?.deskId !== deskId || !thread.session) return void problems.push(`dropped ${deltas.length} delta(s) for ${threadId}: no provider session`);
        for (const delta of deltas) apply(threadId, thread, delta);
      },
      requestInteraction: () => Promise.reject(new Error("The fake desk takes no interaction")),
      callTool: () => Promise.reject(new Error("The fake desk calls no tool")),
      modelsChanged: () => {},
      readAttachment: () => Promise.reject(new Error("The fake desk reads no attachment")),
    };
  }

  function apply(threadId: string, thread: DeskThread, delta: Delta): void {
    const turn = open(thread);
    switch (delta.kind) {
      case "input.accepted":
        if (!thread.accepted.has(delta.clientRequestId)) problems.push(`${threadId}: accepted ${delta.clientRequestId}, which bb never sent`);
        return;
      case "turn.open":
        if (turn !== null) return void problems.push(`${threadId}: a turn opened inside an open turn`);
        thread.turns.push({ by: thread.waiting.length > 0 ? "user" : "desk", user: thread.waiting.splice(0), messages: [], end: null });
        return hooks.opened(threadId);
      case "item.open": {
        const key = delta.key.providerItemId;
        if (turn === null || thread.openItem !== null || key === undefined) return void problems.push(`${threadId}: an item opened with no key, no open turn, or inside another`);
        if (thread.keys.has(key)) return void problems.push(`${threadId}: item key ${key} used twice`);
        thread.keys.add(key);
        thread.openItem = key;
        return;
      }
      case "item.close": {
        const key = delta.key.providerItemId;
        if (turn === null || key === undefined || thread.openItem !== key) return void problems.push(`${threadId}: an item closed that wasn't open`);
        thread.openItem = null;
        if (delta.item.type === "agentMessage") turn.messages.push({ key, text: delta.item.text });
        return;
      }
      case "turn.boundary":
        if (turn === null) return void problems.push(`${threadId}: a boundary with no open turn`);
        turn.end = { status: delta.status, error: delta.error?.message ?? null };
        return hooks.ended(threadId);
      default:
        return void problems.push(`${threadId}: a ${delta.kind} delta the relay never emits`);
    }
  }

  /** Every session call bb made to a desk, in order: a thread started once, and resumed by a bridge that hasn't attached it since it registered. */
  const sessions: { call: "threadStart" | "threadResume"; threadId: string }[] = [];

  /**
   * bb submits a turn to the desk: recording its request first, then starting its session, as bb
   * does once per thread, resuming it for a bridge registered since, and steering a turn that is open.
   * `retryOf`: the request a Retry re-submits; `picked`, the model and level it goes on, the picker's unless a Retry names its request's.
   */
  async function submit(threadId: string, input: Input, by: "user" | "plugin" | "bb", retryOf: string | null = null, picked: Picked = deskThread(threadId).picked): Promise<void> {
    hooks.writable(threadId);
    const thread = deskThread(threadId);
    const bridge = bridges.get(thread.deskId);
    if (bridge === undefined) throw new Error(`No bridge for ${thread.deskId}`);
    const clientRequestId = `req_${++requests}`;
    thread.accepted.add(clientRequestId);
    const initiator = retryOf === null && by !== "bb" ? "user" : "system";
    hooks.requested(threadId, { requestId: clientRequestId, ...(retryOf === null ? {} : { retryOfRequestId: retryOf }), initiator, senderThreadId: null, ...(by === "bb" ? { systemMessageKind: "ownership-assigned" } : {}), input: structuredClone(input) });
    if (by === "user" && retryOf === null) thread.lastRequest = { id: clientRequestId, picked: { ...picked } };
    const turn = open(thread);
    const text = input.flatMap((part) => (part.type === "text" && part.visibility !== "agent-only" ? [part.text] : []));
    if (by === "user" && turn !== null) turn.user.push(...text);
    else if (by === "user") thread.waiting.push(...text);
    const options = { ...picked, permissionMode: "auto", approvalReviewer: "automatic", permissionEscalation: "deny", permissionScope: "workspace" } as const;
    if (!thread.attached) {
      const construction = { threadId, options, dynamicTools: [], instructionMode: "append" as const };
      sessions.push({ call: thread.session ? "threadResume" : "threadStart", threadId });
      if (thread.session) await bridge.threadResume({ ...construction, providerThreadId: threadId, providerThreadPrompted: true });
      else await bridge.threadStart(construction);
      Object.assign(thread, { session: true, attached: true });
    }
    const params = { threadId, providerThreadId: threadId, input, clientRequestId, options, dynamicTools: [] };
    if (turn !== null && bridge.turnSteer !== undefined) await bridge.turnSteer({ ...params, expectedTurnId: `turn_${thread.turns.length}` });
    else await bridge.turnStart(params);
  }

  return {
    /** bb's providers.register: a server-placed desk's bridge is made once, with its host. */
    register(declaration: PluginProviderDeclaration): { dispose(): void } {
      const factory = declaration.experimental_serverBridge;
      if (declaration.experimental_placement === "server" && factory !== undefined) bridges.set(declaration.id, factory(hostOf(declaration.id)));
      // As bb does, a bridge registered anew holds no session: each of its threads' next turn resumes one.
      for (const thread of threads.values()) if (thread.deskId === declaration.id) thread.attached = false;
      levels.set(declaration.id, declaration.capabilities.reasoningLevels);
      return { dispose: () => void bridges.delete(declaration.id) };
    },
    firstTurns,
    /** Why bb refuses a thread on the desk at `reasoningLevel`, as it validates the level against the desk's declaration; null: it takes it. */
    refusal: (deskId: string, reasoningLevel: string | undefined): string | null =>
      reasoningLevel === undefined || levels.get(deskId)?.includes(reasoningLevel) === true ? null : `Reasoning level ${reasoningLevel} is not supported by ${deskId}`,
    /** Whether the provider is one of the plugin's desks. */
    isDesk: (providerId: string): boolean => bridges.has(providerId),
    /** bb made the desk thread on `picked` with its spawn's first message, which it submits as the thread's first turn. */
    async spawned(threadId: string, deskId: string, picked: Picked, input: Input): Promise<void> {
      threads.set(threadId, { deskId, session: false, attached: false, turns: [], waiting: [], openItem: null, keys: new Set(), accepted: new Set(), lastRequest: null, picked });
      if (firstTurns.holding) firstTurns.held.push(() => submit(threadId, input, "plugin"));
      else await submit(threadId, input, "plugin");
    },
    /** The user sends a message in the chat. */
    send: (threadId: string, input: Input): Promise<void> => submit(threadId, input, "user"),
    /** Someone sends the chat a message on `picked`, as `bb thread tell --model` does: bb takes any model and level, and the chat keeps them. */
    async tell(threadId: string, input: Input, picked: Picked): Promise<void> {
      deskThread(threadId).picked = { ...picked };
      await submit(threadId, input, "user");
    },
    /**
     * The user picks a model and level in the chat's picker, which it holds for this and every later
     * message. As bb does, the picker offers only the models the desk lists, with each one's levels.
     */
    async pick(threadId: string, picked: Picked): Promise<void> {
      const thread = deskThread(threadId);
      const list = await bridges.get(thread.deskId)?.listModels?.();
      const listed = [...(list?.models ?? []), ...(list?.selectedOnlyModels ?? [])].find(({ id }) => id === picked.model);
      if (!listed?.supportedReasoningEfforts.some(({ reasoningEffort }) => reasoningEffort === picked.reasoningLevel)) throw new Error(`The picker of ${thread.deskId} offers no ${picked.model} at ${picked.reasoningLevel}`);
      thread.picked = { ...picked };
    },
    /** The models the desk's picker lists, and those it shows only once selected or searched for, as bb asks its bridge for them. */
    async models(deskId: string) {
      const bridge = bridges.get(deskId);
      if (bridge?.listModels === undefined) throw new Error(`No bridge lists models for ${deskId}`);
      return bridge.listModels();
    },
    /** What the chat's picker holds now: a copy. */
    picked: (threadId: string): Picked => ({ ...deskThread(threadId).picked }),
    /** bb sends the chat its own notice, as when a thread is moved under it: "[bb system]", then what happened, marked on its request as bb's. */
    notice: (threadId: string, text: string): Promise<void> => submit(threadId, [{ type: "text", text: `[bb system]\n\n${text}`, mentions: [] }], "bb"),
    /**
     * The user presses Continue under the chat's failed turn. As bb does for a failed turn whose
     * message the desk took, it re-submits the thread's last request as bb's own agent-only "Please
     * continue.", naming that request, on the model and level that request went on, whatever the
     * picker holds now (retryExecution, bb 0.52).
     */
    async retry(threadId: string): Promise<void> {
      const { turns, lastRequest } = deskThread(threadId);
      if (turns.at(-1)?.end?.status !== "failed" || lastRequest === null) throw new Error(`bb shows no Continue in ${threadId}`);
      await submit(threadId, [{ type: "text", text: "Please continue.", mentions: [], visibility: "agent-only" }], "plugin", lastRequest.id, lastRequest.picked);
    },
    /** The user presses Stop in the chat, as bb's Stop reaches a desk while its turn is open. */
    async stop(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      const bridge = bridges.get(thread.deskId);
      if (bridge === undefined || open(thread) === null) throw new Error(`bb shows no Stop in ${threadId}`);
      await bridge.threadStop({ threadId, providerThreadId: threadId, intent: "interrupt", activeTurnId: `turn_${thread.turns.length}` });
    },
    /** The plugin reloaded: bb registers the desk again, and ends the turns it held working as interrupted. */
    async recover(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      const turn = open(thread);
      await bridges.get(thread.deskId)?.recoverThreads?.({ threads: [{ threadId, providerThreadId: threadId, clientRequestId: null }] });
      if (turn !== null) turn.end = { status: "interrupted", error: null };
      if (turn !== null) hooks.ended(threadId);
    },
    /** Every session call bb made to a desk, in order: a copy. */
    sessions: () => sessions.map((call) => ({ ...call })),
    /** The thread's turns as bb shows them: a copy. */
    turns: (threadId: string): ShownTurn[] => structuredClone(deskThread(threadId).turns),
    /** What bb dropped or refused so far: a copy. */
    problems: (): string[] => [...problems],
  };
}
