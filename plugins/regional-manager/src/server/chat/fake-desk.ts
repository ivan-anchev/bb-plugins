// Tests only: bb's side of the plugin's server-placed desks, as strict as bb in what the relay leans
// on. bb starts a desk thread's provider session (threadStart) before its first turn, and drops what
// a desk emits into a thread with none; a turn opens before its items, and nothing lands after its
// boundary until another opens; each message's key is the thread's own; each turn carries the
// model and level the thread's picker holds, which is one the desk lists; and what a test reads is
// a copy, never the live state. A question's card, as bb 0.52 does it (measured live, BBP-268):
// it needs an open turn; bb stores whatever payload it is given; a turn that ends under it rejects
// the desk's request but leaves the card pending in place of the composer; Stop, its Cancel and a
// reload reject it and mark it interrupted; and nothing the user sends reaches the desk while one
// waits. A message's plugin mention reaches the desk, and the request bb records, with the context
// its plugin resolved appended as agent-only text, and Continue re-submits a request on the model
// and level that request ran on (appendPluginMentionContext, retryExecution, bb 0.52).
import { interactionRequestPayloadSchema } from "@get-bb/plugin-sdk/provider-bridge";
import type {
  experimental_PluginServerBridge as Bridge,
  experimental_PluginServerBridgeHost as Host,
  experimental_PluginServerBridgeTurnStartParams as TurnStart,
  PluginProviderDeclaration,
} from "@get-bb/plugin-sdk";
import type { InteractionPayload } from "../../model/interaction.ts";

type Delta = Parameters<Host["emit"]>[1][number];
type CardPayload = Parameters<Host["requestInteraction"]>[0]["payload"];
type CardAnswer = Awaited<ReturnType<Host["requestInteraction"]>>;
/** A card the desk asked for whose request still waits: its thread, and how bb answers the desk. */
type Waiting = { threadId: string; deskId: string; answer(answer: CardAnswer): void; reject(error: Error): void };
type Input = TurnStart["input"];

/** A turn of a desk thread as bb shows it: who opened it, the user's messages and the desk's, each by its key and the seq of its item/completed, and how it ended (null: still open). */
export type ShownTurn = {
  by: "user" | "desk";
  user: string[];
  messages: { key: string; text: string; seq: number }[];
  end: { status: "completed" | "interrupted" | "failed"; error: string | null } | null;
};

/**
 * A desk message's text as the chat shows it: a note's directive line that draws nothing, as a
 * summary's alone does (note.ts messageMarkdown), left out; the rest as written.
 */
export const asShown = (text: string): string => text.replace(/\n\n::rm-notes\{ids="[^"]*" only="summary"\}$/u, "");

/** A model and reasoning level, as the chat's picker holds them; a message bb sends on a model alone has none. */
type Picked = { model: string; reasoningLevel?: string };

/** What a plugin resolves each of its mentions to, as bb appends it to the message. */
const RESOLVED_CONTEXT = "The ticket's body, as its plugin resolved it.";

/**
 * A desk thread: its session, its turns, the user's messages waiting for the turn the desk opens for
 * them, each by its request, and whether the desk accepted it yet (bb shows it in the turn open as
 * it is accepted, or the next one the desk opens; a turn opened before it is accepted isn't theirs),
 * every request bb sent it, the id of the user's last, which bb's Retry re-submits, what each
 * request ran on, by its id, and what its picker holds: what it was spawned on, until the user picks another.
 */
type DeskThread = {
  deskId: string;
  session: boolean;
  attached: boolean;
  turns: ShownTurn[];
  waiting: { request: string; text: string[]; accepted: boolean }[];
  openItem: string | null;
  keys: Set<string>;
  reused: string[];
  accepted: Set<string>;
  lastRequest: string | null;
  ranOn: Map<string, Picked>;
  picked: Picked;
};

/** A desk thread's request as bb records it before it calls the desk: its id, the request a retry re-submits, and the message. */
type DeskRequest = { requestId: string; retryOfRequestId?: string; initiator: string; senderThreadId: null; systemMessageKind?: string; input: Input };

/** What the fake bb does as a desk thread's turn opens or ends, or a request reaches it, to keep the thread's status, turns and events. */
type TurnHooks = {
  opened(threadId: string): void;
  ended(threadId: string): void;
  requested(threadId: string, request: DeskRequest): void;
  /** bb records a message the desk drew, as the item/completed event its message link names; its seq. */
  drew(threadId: string, text: string): number;
  /** bb records that the desk accepted a request's message, as turn/input/accepted. */
  accepted(threadId: string): void;
  /** bb records that it refused a request at the door, as client/turn/rejected. */
  rejected(threadId: string, requestId: string): void;
  /** bb marks the thread read as the user sends in it, and says so. */
  readBySending(threadId: string): Promise<void>;
  /** Throws as bb refuses a message to the thread before taking it: archived or deleted. */
  writable(threadId: string): void;
  /** bb stores a card the desk asks for as the thread's pending interaction, and announces it; returns its id. */
  carded(threadId: string, payload: CardPayload): string;
  /** A card's interaction is settled in bb, answered or interrupted. */
  cardEnded(threadId: string, interactionId: string, status: "resolved" | "interrupted"): void;
  /** The thread's pending interactions, as bb lists them. */
  pendingCards(threadId: string): { id: string; payload: InteractionPayload }[];
};

export function fakeDesks(hooks: TurnHooks) {
  const bridges = new Map<string, Bridge>();
  /** Each desk's declared reasoning levels: bb refuses a thread on a level its provider doesn't declare. */
  const levels = new Map<string, readonly string[]>();
  const threads = new Map<string, DeskThread>();
  /** Everything bb dropped or refused, as its reportProblem logs it. */
  const problems: string[] = [];
  /** Set `holding` to keep each new desk thread's first turn, sent at once, from its desk, so the thread has no session, until the test calls its release in `held`. */
  const firstTurns: { holding: boolean; held: (() => Promise<void>)[] } = { holding: false, held: [] };
  let requests = 0;
  /** Each card whose request the desk still waits on, by its interaction's id. */
  const waiting = new Map<string, Waiting>();
  /** Set by failNextEmit: why bb throws at the next emit into the thread, before it draws any of it, by thread. */
  const failing = new Map<string, string>();

  /** bb rejects every card the desk still waits on in the thread (or the desk), marking each `status` (null: left pending, as a card whose turn ended is). */
  function rejectCards(which: (card: Waiting) => boolean, why: string, status: "interrupted" | null): void {
    for (const [interactionId, card] of [...waiting]) {
      if (!which(card)) continue;
      waiting.delete(interactionId);
      if (status !== null) hooks.cardEnded(card.threadId, interactionId, status);
      card.reject(new Error(why));
    }
  }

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
        const why = failing.get(threadId);
        if (failing.delete(threadId)) throw new Error(why);
        const thread = threads.get(threadId);
        if (thread?.deskId !== deskId || !thread.session) return void problems.push(`dropped ${deltas.length} delta(s) for ${threadId}: no provider session`);
        for (const delta of deltas) apply(threadId, thread, delta);
      },
      requestInteraction({ threadId, payload }) {
        const thread = threads.get(threadId);
        if (thread?.deskId !== deskId || open(thread) === null) return Promise.reject(new Error(`No open turn in ${threadId}`));
        // why recorded, not refused: bb stores a payload it then can't read, and the row blocks the thread for good (BBP-242).
        if (!interactionRequestPayloadSchema.safeParse(payload).success) problems.push(`${threadId}: stored a card bb can't read`);
        const interactionId = hooks.carded(threadId, payload);
        return new Promise<CardAnswer>((answer, reject) => void waiting.set(interactionId, { threadId, deskId, answer, reject }));
      },
      callTool: () => Promise.reject(new Error("The fake desk calls no tool")),
      modelsChanged: () => {},
      readAttachment: () => Promise.reject(new Error("The fake desk reads no attachment")),
    };
  }

  function apply(threadId: string, thread: DeskThread, delta: Delta): void {
    const turn = open(thread);
    switch (delta.kind) {
      case "input.accepted": {
        if (!thread.accepted.has(delta.clientRequestId)) problems.push(`${threadId}: accepted ${delta.clientRequestId}, which bb never sent`);
        hooks.accepted(threadId);
        const message = thread.waiting.find(({ request }) => request === delta.clientRequestId);
        if (message === undefined) return;
        if (turn === null) return void (message.accepted = true);
        turn.user.push(...message.text);
        thread.waiting = thread.waiting.filter((each) => each !== message);
        return;
      }
      case "turn.open":
        if (turn !== null) return void problems.push(`${threadId}: a turn opened inside an open turn`);
        const taken = thread.waiting.filter(({ accepted }) => accepted);
        thread.waiting = thread.waiting.filter(({ accepted }) => !accepted);
        thread.turns.push({ by: taken.length > 0 ? "user" : "desk", user: taken.flatMap(({ text }) => text), messages: [], end: null });
        return hooks.opened(threadId);
      case "item.open": {
        const key = delta.key.providerItemId;
        if (turn === null || thread.openItem !== null || key === undefined) return void problems.push(`${threadId}: an item opened with no key, no open turn, or inside another`);
        if (thread.keys.has(key)) thread.reused.push(key);
        thread.keys.add(key);
        thread.openItem = key;
        return;
      }
      case "item.close": {
        const key = delta.key.providerItemId;
        if (turn === null || key === undefined || thread.openItem !== key) return void problems.push(`${threadId}: an item closed that wasn't open`);
        thread.openItem = null;
        if (delta.item.type !== "agentMessage") return;
        // why: bb maps an item key back to the item it drew (bbItemIdByProviderItemId, bb 0.52), so the same message again shows once, and a different one under an old key would replace it.
        const drawn = thread.turns.flatMap(({ messages }) => messages).find((message) => message.key === key);
        if (drawn === undefined) turn.messages.push({ key, text: delta.item.text, seq: hooks.drew(threadId, delta.item.text) });
        else if (drawn.text !== delta.item.text) problems.push(`${threadId}: item key ${key} used again for another message`);
        return;
      }
      case "turn.boundary":
        if (turn === null) return void problems.push(`${threadId}: a boundary with no open turn`);
        if ([...waiting.values()].some((card) => card.threadId === threadId)) problems.push(`${threadId}: a turn ended under a card, whose row stays in place of the composer`);
        rejectCards((card) => card.threadId === threadId, "Turn ended before the request was answered", null);
        turn.end = { status: delta.status, error: delta.error?.message ?? null };
        return hooks.ended(threadId);
      default:
        return void problems.push(`${threadId}: a ${delta.kind} delta the relay never emits`);
    }
  }

  /** bb made a desk thread, with no session yet. */
  const made = (threadId: string, deskId: string, picked: Picked): void =>
    void threads.set(threadId, { deskId, session: false, attached: false, turns: [], waiting: [], openItem: null, keys: new Set(), reused: [], accepted: new Set(), lastRequest: null, ranOn: new Map(), picked });

  /** Every session call bb made to a desk, in order: a thread started once, and resumed by a bridge that hasn't attached it since it registered. */
  const sessions: { call: "threadStart" | "threadResume"; threadId: string }[] = [];

  /**
   * bb submits a turn to the desk: recording its request first, then starting its session, as bb
   * does once per thread, resuming it for a bridge registered since, and steering a turn that is open.
   * `retryOf`: the request a Retry re-submits.
   */
  async function submit(threadId: string, input: Input, by: "user" | "plugin" | "bb", retryOf: string | null = null): Promise<void> {
    hooks.writable(threadId);
    const thread = deskThread(threadId);
    if (hooks.pendingCards(threadId).length > 0) throw new Error(`bb queues a message to ${threadId} until its pending card settles`);
    const bridge = bridges.get(thread.deskId);
    if (bridge === undefined) throw new Error(`No bridge for ${thread.deskId}`);
    const clientRequestId = `req_${++requests}`;
    thread.accepted.add(clientRequestId);
    const picked = retryOf === null ? thread.picked : ranOn(thread, retryOf);
    thread.ranOn.set(clientRequestId, picked);
    const delivered = [...input, ...mentionContext(input)];
    const initiator = retryOf === null && by !== "bb" ? "user" : "system";
    hooks.requested(threadId, { requestId: clientRequestId, ...(retryOf === null ? {} : { retryOfRequestId: retryOf }), initiator, senderThreadId: null, ...(by === "bb" ? { systemMessageKind: "ownership-assigned" } : {}), input: structuredClone(delivered) });
    if (by === "user") await hooks.readBySending(threadId);
    const turn = open(thread);
    const text = input.flatMap((part) => (part.type === "text" && part.visibility !== "agent-only" ? [part.text] : []));
    // why a plugin's message too: bb shows what of a spawn's message isn't agent-only as the user's, as a manager's goal opens its chat.
    const shown = by === "user" || (by === "plugin" && text.length > 0);
    // why a shown one: bb's Continue re-submits the thread's last message, a spawn's visible one included.
    if (shown && retryOf === null) thread.lastRequest = clientRequestId;
    if (shown && turn !== null) turn.user.push(...text);
    else if (shown) thread.waiting.push({ request: clientRequestId, text, accepted: false });
    const options = { ...picked, permissionMode: "auto", approvalReviewer: "automatic", permissionEscalation: "deny", permissionScope: "workspace" } as const;
    if (!thread.attached) {
      const construction = { threadId, options, dynamicTools: [], instructionMode: "append" as const };
      sessions.push({ call: thread.session ? "threadResume" : "threadStart", threadId });
      if (thread.session) await bridge.threadResume({ ...construction, providerThreadId: threadId, providerThreadPrompted: true });
      else await bridge.threadStart(construction);
      Object.assign(thread, { session: true, attached: true });
    }
    const params = { threadId, providerThreadId: threadId, input: delivered, clientRequestId, options, dynamicTools: [] };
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
      made(threadId, deskId, picked);
      if (firstTurns.holding) firstTurns.held.push(() => submit(threadId, input, "plugin"));
      else await submit(threadId, input, "plugin");
    },
    /**
     * bb made the desk thread on `picked` with its spawn's first message scheduled for later, held in
     * its queue (measured live, bb 0.52): returns what submits it as the thread's first turn, as bb
     * sends the row then.
     */
    scheduled(threadId: string, deskId: string, picked: Picked, input: Input): () => Promise<void> {
      made(threadId, deskId, picked);
      return () => submit(threadId, input, "plugin");
    },
    /** The user sends a message in the chat. */
    send: (threadId: string, input: Input): Promise<void> => submit(threadId, input, "user"),
    /**
     * The user sends a message in the chat that bb refuses at the door, before the desk hears of it,
     * as it does a turn it can't confirm started (client/turn/rejected, bb 0.52): bb records its
     * request and marks the chat read, then records its refusal as the test calls what this returns.
     */
    async refused(threadId: string, input: Input): Promise<() => void> {
      hooks.writable(threadId);
      deskThread(threadId);
      const requestId = `req_${++requests}`;
      hooks.requested(threadId, { requestId, initiator: "user", senderThreadId: null, input: structuredClone(input) });
      await hooks.readBySending(threadId);
      return () => hooks.rejected(threadId, requestId);
    },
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
     * continue.", naming that request, on the model and level that request ran on, whatever the
     * picker holds now.
     */
    async retry(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      if (thread.turns.at(-1)?.end?.status !== "failed" || thread.lastRequest === null) throw new Error(`bb shows no Continue in ${threadId}`);
      await submit(threadId, [{ type: "text", text: "Please continue.", mentions: [], visibility: "agent-only" }], "plugin", thread.lastRequest);
    },
    /** The user presses Stop in the chat, as bb's Stop reaches a desk while its turn is open. */
    async stop(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      const bridge = bridges.get(thread.deskId);
      if (bridge === undefined || open(thread) === null) throw new Error(`bb shows no Stop in ${threadId}`);
      await bridge.threadStop({ threadId, providerThreadId: threadId, intent: "interrupt", activeTurnId: `turn_${thread.turns.length}` });
      rejectCards((card) => card.threadId === threadId, "Thread stopped", "interrupted");
    },
    /** The user presses Cancel on the chat's card: as bb does, it stops the thread (bb 0.52, measured live). */
    cancelCard(threadId: string): Promise<void> {
      if (hooks.pendingCards(threadId).length === 0) throw new Error(`No card in ${threadId}`);
      return this.stop(threadId);
    },
    /**
     * The user answers the card bb shows in the chat: an option by its label, or their own words. As bb
     * does, a card whose turn ended still takes the answer, which then reaches nobody.
     */
    answerCard(threadId: string, given: { option: string } | { words: string }): void {
      const [card] = hooks.pendingCards(threadId);
      if (card === undefined || card.payload.kind !== "user_question") throw new Error(`No card in ${threadId}`);
      const [question] = card.payload.questions;
      if (question === undefined) throw new Error(`The card in ${threadId} asks nothing`);
      const value = "option" in given ? question.options?.find(({ label }) => label === given.option)?.value : undefined;
      if ("option" in given && value === undefined) throw new Error(`The card in ${threadId} offers no ${given.option}`);
      hooks.cardEnded(threadId, card.id, "resolved");
      const answer = { kind: "user_answer" as const, answers: { [question.id]: value === undefined ? { selected: [], freeText: "words" in given ? given.words : "" } : { selected: [value] } } };
      waiting.get(card.id)?.answer(answer);
      waiting.delete(card.id);
    },
    /** The plugin resolved a card through bb's interactions API: the desk's request gets that answer. */
    resolved(interactionId: string, answer: CardAnswer): void {
      waiting.get(interactionId)?.answer(answer);
      waiting.delete(interactionId);
    },
    /** The plugin reloaded: bb registers the desk again, and ends the turns it held working as interrupted. */
    async recover(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      const turn = open(thread);
      rejectCards((card) => card.deskId === thread.deskId, `Provider "${thread.deskId}" was unregistered`, "interrupted");
      await bridges.get(thread.deskId)?.recoverThreads?.({ threads: [{ threadId, providerThreadId: threadId, clientRequestId: null }] });
      if (turn !== null) turn.end = { status: "interrupted", error: null };
      if (turn !== null) hooks.ended(threadId);
    },
    /** bb throws `why` at the desk's next emit into the thread, before it draws any of it, as a host gone mid-call does. */
    failNextEmit(threadId: string, why: string): void {
      failing.set(threadId, why);
    },
    /** Every session call bb made to a desk, in order: a copy. */
    sessions: () => sessions.map((call) => ({ ...call })),
    /** Each item key the desk emitted again in the thread, in order: a copy. */
    reusedKeys: (threadId: string): string[] => [...deskThread(threadId).reused],
    /** The thread's turns as bb shows them: a copy. */
    turns: (threadId: string): ShownTurn[] => structuredClone(deskThread(threadId).turns),
    /** What bb dropped or refused so far: a copy. */
    problems: (): string[] => [...problems],
  };
}

/** What a request ran on, by its id; throws for one bb never sent the thread. */
function ranOn(thread: DeskThread, requestId: string): Picked {
  const picked = thread.ranOn.get(requestId);
  if (picked === undefined) throw new Error(`bb sent no request ${requestId}`);
  return picked;
}

/** The context bb appends for each plugin item the message mentions, as agent-only text. */
function mentionContext(input: Input): Input {
  return input.flatMap((part) =>
    part.type !== "text"
      ? []
      : part.mentions.flatMap(({ resource }) =>
          resource.kind === "plugin" ? [{ type: "text" as const, text: `Context for @${resource.label} (resolved by plugin "${resource.pluginId}"):\n\n${RESOLVED_CONTEXT}`, mentions: [], visibility: "agent-only" as const }] : [],
        ),
  );
}
