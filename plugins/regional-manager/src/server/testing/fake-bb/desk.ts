import { interactionRequestPayloadSchema } from "@get-bb/plugin-sdk/provider-bridge";
import type {
  experimental_PluginServerBridge as Bridge,
  experimental_PluginServerBridgeHost as Host,
  experimental_PluginServerBridgeTurnStartParams as TurnStart,
  PluginProviderDeclaration,
} from "@get-bb/plugin-sdk";
import type { InteractionPayload } from "../../../model/interaction.ts";

type Delta = Parameters<Host["emit"]>[1][number];
type CardPayload = Parameters<Host["requestInteraction"]>[0]["payload"];
type CardAnswer = Awaited<ReturnType<Host["requestInteraction"]>>;
type Waiting = { threadId: string; deskId: string; answer(answer: CardAnswer): void; reject(error: Error): void };
type Input = TurnStart["input"];

export type ShownTurn = {
  by: "user" | "desk";
  user: string[];
  messages: { key: string; text: string; seq: number }[];
  end: { status: "completed" | "interrupted" | "failed"; error: string | null } | null;
};

export const asShown = (text: string): string => text.replace(/\n\n::rm-notes\{ids="[^"]*" only="summary"\}$/u, "");

type Picked = { model: string; reasoningLevel?: string };

const RESOLVED_CONTEXT = "The ticket's body, as its plugin resolved it.";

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

type DeskRequest = { requestId: string; retryOfRequestId?: string; initiator: string; senderThreadId: null; systemMessageKind?: string; input: Input };

type TurnHooks = {
  opened(threadId: string): void;
  ended(threadId: string): void;
  requested(threadId: string, request: DeskRequest): void;
  drew(threadId: string, text: string): number;
  accepted(threadId: string): void;
  rejected(threadId: string, requestId: string): void;
  writable(threadId: string): void;
  carded(threadId: string, payload: CardPayload): string;
  cardEnded(threadId: string, interactionId: string, status: "resolved" | "interrupted"): void;
  pendingCards(threadId: string): { id: string; payload: InteractionPayload }[];
};

export function fakeDesks(hooks: TurnHooks) {
  const bridges = new Map<string, Bridge>();
  const levels = new Map<string, readonly string[]>();
  const threads = new Map<string, DeskThread>();
  const problems: string[] = [];
  const firstTurns: { holding: boolean; held: (() => Promise<void>)[] } = { holding: false, held: [] };
  let requests = 0;
  const waiting = new Map<string, Waiting>();
  const failing = new Map<string, string>();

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

  const made = (threadId: string, deskId: string, picked: Picked): void =>
    void threads.set(threadId, { deskId, session: false, attached: false, turns: [], waiting: [], openItem: null, keys: new Set(), reused: [], accepted: new Set(), lastRequest: null, ranOn: new Map(), picked });

  const sessions: { call: "threadStart" | "threadResume"; threadId: string }[] = [];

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
    const turn = open(thread);
    const text = input.flatMap((part) => (part.type === "text" && part.visibility !== "agent-only" ? [part.text] : []));
    const shown = by === "user" || (by === "plugin" && text.length > 0);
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
    register(declaration: PluginProviderDeclaration): { dispose(): void } {
      const factory = declaration.experimental_serverBridge;
      if (declaration.experimental_placement === "server" && factory !== undefined) bridges.set(declaration.id, factory(hostOf(declaration.id)));
      for (const thread of threads.values()) if (thread.deskId === declaration.id) thread.attached = false;
      levels.set(declaration.id, declaration.capabilities.reasoningLevels);
      return { dispose: () => void bridges.delete(declaration.id) };
    },
    firstTurns,
    refusal: (deskId: string, reasoningLevel: string | undefined): string | null =>
      reasoningLevel === undefined || levels.get(deskId)?.includes(reasoningLevel) === true ? null : `Reasoning level ${reasoningLevel} is not supported by ${deskId}`,
    isDesk: (providerId: string): boolean => bridges.has(providerId),
    async spawned(threadId: string, deskId: string, picked: Picked, input: Input): Promise<void> {
      made(threadId, deskId, picked);
      if (firstTurns.holding) firstTurns.held.push(() => submit(threadId, input, "plugin"));
      else await submit(threadId, input, "plugin");
    },
    scheduled(threadId: string, deskId: string, picked: Picked, input: Input): () => Promise<void> {
      made(threadId, deskId, picked);
      return () => submit(threadId, input, "plugin");
    },
    send: (threadId: string, input: Input): Promise<void> => submit(threadId, input, "user"),
    async refused(threadId: string, input: Input): Promise<() => void> {
      hooks.writable(threadId);
      deskThread(threadId);
      const requestId = `req_${++requests}`;
      hooks.requested(threadId, { requestId, initiator: "user", senderThreadId: null, input: structuredClone(input) });
      return () => hooks.rejected(threadId, requestId);
    },
    async tell(threadId: string, input: Input, picked: Picked): Promise<void> {
      deskThread(threadId).picked = { ...picked };
      await submit(threadId, input, "user");
    },
    async pick(threadId: string, picked: Picked): Promise<void> {
      const thread = deskThread(threadId);
      const list = await bridges.get(thread.deskId)?.listModels?.();
      const listed = [...(list?.models ?? []), ...(list?.selectedOnlyModels ?? [])].find(({ id }) => id === picked.model);
      if (!listed?.supportedReasoningEfforts.some(({ reasoningEffort }) => reasoningEffort === picked.reasoningLevel)) throw new Error(`The picker of ${thread.deskId} offers no ${picked.model} at ${picked.reasoningLevel}`);
      thread.picked = { ...picked };
    },
    async models(deskId: string) {
      const bridge = bridges.get(deskId);
      if (bridge?.listModels === undefined) throw new Error(`No bridge lists models for ${deskId}`);
      return bridge.listModels();
    },
    picked: (threadId: string): Picked => ({ ...deskThread(threadId).picked }),
    notice: (threadId: string, text: string): Promise<void> => submit(threadId, [{ type: "text", text: `[bb system]\n\n${text}`, mentions: [] }], "bb"),
    async retry(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      if (thread.turns.at(-1)?.end?.status !== "failed" || thread.lastRequest === null) throw new Error(`bb shows no Continue in ${threadId}`);
      await submit(threadId, [{ type: "text", text: "Please continue.", mentions: [], visibility: "agent-only" }], "plugin", thread.lastRequest);
    },
    async stop(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      const bridge = bridges.get(thread.deskId);
      if (bridge === undefined || open(thread) === null) throw new Error(`bb shows no Stop in ${threadId}`);
      await bridge.threadStop({ threadId, providerThreadId: threadId, intent: "interrupt", activeTurnId: `turn_${thread.turns.length}` });
      rejectCards((card) => card.threadId === threadId, "Thread stopped", "interrupted");
    },
    cancelCard(threadId: string): Promise<void> {
      if (hooks.pendingCards(threadId).length === 0) throw new Error(`No card in ${threadId}`);
      return this.stop(threadId);
    },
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
    resolved(interactionId: string, answer: CardAnswer): void {
      waiting.get(interactionId)?.answer(answer);
      waiting.delete(interactionId);
    },
    async recover(threadId: string): Promise<void> {
      const thread = deskThread(threadId);
      const turn = open(thread);
      rejectCards((card) => card.deskId === thread.deskId, `Provider "${thread.deskId}" was unregistered`, "interrupted");
      await bridges.get(thread.deskId)?.recoverThreads?.({ threads: [{ threadId, providerThreadId: threadId, clientRequestId: null }] });
      if (turn !== null) turn.end = { status: "interrupted", error: null };
      if (turn !== null) hooks.ended(threadId);
    },
    failNextEmit(threadId: string, why: string): void {
      failing.set(threadId, why);
    },
    sessions: () => sessions.map((call) => ({ ...call })),
    reusedKeys: (threadId: string): string[] => [...deskThread(threadId).reused],
    turns: (threadId: string): ShownTurn[] => structuredClone(deskThread(threadId).turns),
    problems: (): string[] => [...problems],
  };
}

function ranOn(thread: DeskThread, requestId: string): Picked {
  const picked = thread.ranOn.get(requestId);
  if (picked === undefined) throw new Error(`bb sent no request ${requestId}`);
  return picked;
}

function mentionContext(input: Input): Input {
  return input.flatMap((part) =>
    part.type !== "text"
      ? []
      : part.mentions.flatMap(({ resource }) =>
          resource.kind === "plugin" ? [{ type: "text" as const, text: `Context for @${resource.label} (resolved by plugin "${resource.pluginId}"):\n\n${RESOLVED_CONTEXT}`, mentions: [], visibility: "agent-only" as const }] : [],
        ),
  );
}
