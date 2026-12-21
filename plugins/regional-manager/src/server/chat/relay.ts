// The relay between a manager's chat and its work thread. It forwards what the user sends, holds the
// chat's turn open (bb's Working and Stop) while the manager reads it, posts the manager's crew_reply
// that answers it, sends a wake's crew_reply as news, a message of its own, at once unless a message
// of the user's is being answered (reply/news.ts: then as that turn closes, after the answer, or on
// the tick), and, as each work turn that read one of the user's messages ends, posts that
// turn's last words when the manager said nothing for it, closing the chat's turn once nothing of
// the user's waits or is read (model/chat/chat-turn.ts decides; this file talks to bb). That
// fallback is a note (model/chat/note.ts): the lead sentence of the words, the rest folded; or, when
// the manager's crew_reply in that turn was refused and none accepted, what it tried to send. What bb
// announces of a queue row (sent, removed) is applied as a fact, with no read; then every signal
// and the tick settle the chat one way: read bb's state of the work thread, step, and show the
// step. A read that fails changes nothing, and the next signal or the tick settles from bb's state
// then. A work-thread failure ends the chat's turn; Continue retries it through bb, and the relay
// never sends, reorders or re-queues anything in the work thread's queue: bb holds a failed
// thread's queue by design and drains it once the retried turn completes. Continue under a turn that
// failed on a message bb refused, or one the relay didn't see fail (after a reload), sends nothing
// and says so: the user sends the message again. Stop takes back what is still queued and stops only
// a work turn reading the user's message. A question's card holds the chat's turn open until it
// settles. Every operation on one manager's chat runs through one serial path, and reads the chat
// only once it holds it. A manager started in a chat has no work thread until its chat passes on
// a message of the user's: that message spawns it, hidden, as its first (spawn.ts work), and every
// later one is sent to it. bb's notices never start it. A spawn bb refuses ends the chat's turn
// failed, and Continue, or the next message, starts it.
import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal as Refusal, type PluginLogger, type experimental_PluginServerBridgeHost as Host, type experimental_PluginServerBridgeTurnStartParams as TurnStart } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { holderOf, QUIET, queuedMessageIdSchema, step, stopping, type ChatEvent, type ChatState, type ChatStep, type Close, type Delivery, type Fallback, type QueuedMessageId, type Refused, type Row } from "../../model/chat/chat-turn.ts";
import { isManagerLevel } from "../../model/chat/desks.ts";
import { fallbackNote, messageMarkdown, newNoteId, newsMarkdown, noteOfRefused, visibleText, type News, type Note, type Written } from "../../model/chat/note.ts";
import type { CopiedFile } from "../../model/attachment.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { isClosed } from "../../model/issue/relations.ts";
import type { IssueView } from "../../model/issue/status.ts";
import { stillWaits } from "../../model/verdict/rounds/cap.ts";
import { latestTurnSeq } from "../agents/threads.ts";
import { serialBy } from "../manager/in-turn.ts";
import type { Chat } from "../store/chat/chat-store.ts";
import type { Anchored } from "../store/chat/note-store.ts";
import { spawnRefused } from "../spawn.ts";
import type { Store } from "../store/store.ts";
import { replyAnchors } from "./reply-anchor.ts";
import { createNews, type Answering, type CapsJudged } from "./reply/news.ts";
import { pushNews, type PushBb } from "./news-push.ts";
import type { CurrentViews } from "../issues/views/current-views.ts";
import { continueOf, ensureReadable, isBbNotice, lastWords, messageArriving, originalOf, readsUsersMessage, readWork, requestBound, requestsOfTurn, type WorkBb } from "./work-events.ts";

type Delta = Parameters<Host["emit"]>[1][number];
type Input = TurnStart["input"];
/** A question's card as bb draws it, and the user's answer to it. */
type CardPayload = Parameters<Host["requestInteraction"]>[0]["payload"];
type CardAnswer = Awaited<ReturnType<Host["requestInteraction"]>>;
/** The model and reasoning level the chat's picker sent the message on: bb's, as it lists them for the desk (desk.ts). */
type ModelPick = Pick<TurnStart["options"], "model" | "reasoningLevel">;
/** How bb took a message for the work thread: it runs at once, recorded as the event at `messageSequence` (null: none recorded, as for /clear), or waits in the queue. */
type Sent = { delivery: "sent"; messageSequence: number | null } | { delivery: "queued"; queuedMessage: { id: string } };
/** A manager's chat as its thread stands, with or without a work thread. */
type ChatThread = Pick<Chat, "coordinatorId" | "threadId" | "deskId">;
/** bb's word of a queue row, with the thread it was queued in. */
type RowEvent = { entry: { id: string; threadId: string } };

/** The parts of bb the relay uses, down to the fields it reads. */
type RelayBb = WorkBb & PushBb & {
  /** The plugin's id, which an issue's link names. */
  pluginId: string;
  log: Pick<PluginLogger, "warn">;
  events: {
    on(event: "thread.idle", handler: (payload: { thread: { id: string } }) => void): void;
    on(event: "thread.failed", handler: (payload: { thread: { id: string }; error: string | null }) => void): void;
    on(event: "message.dispatched" | "message.cancelled", handler: (payload: RowEvent) => void): void;
  };
  sdk: {
    threads: {
      send(args: { threadId: string; input: Input; mode: "queue-if-active" }): Promise<Sent>;
      update(args: { threadId: string; model: string; reasoningLevel?: string }): Promise<unknown>;
      retry(args: { threadId: string; turnRequestId: string }): Promise<{ delivery: "sent" } | { delivery: "queued"; queuedMessageId: string }>;
      stop(args: { threadId: string }): Promise<unknown>;
      queuedMessages: { delete(args: { threadId: string; queuedMessageId: string }): Promise<unknown> };
    };
  };
};

type Deps = {
  bb: RelayBb;
  store: Pick<Store, "roleOfThread" | "chat" | "chatOf" | "recordNote" | "recordAnswer" | "insertNotes" | "unanchoredReplies" | "anchorReply" | "messageOf" | "chatRefusal" | "keepChatRefusal" | "waitingNotes" | "owedPointers" | "dropPointers" | "markPosted" | "managersWithNewsWaiting">;
  /** The manager's issues as viewed now: a question at an issue's cap lapses as its issue closes, and its pointer with it. */
  views: Pick<CurrentViews, "whileCurrent">;
  /** Binds a thread from the ticket in its metadata, as bb's spawn answer would (spawn.ts): a chat's first turn can come before that answer. */
  bind(threadId: string): Promise<void>;
  /** Spawns and binds the work thread of a manager started in a chat with `input`, its first message, on `pick` (spawn.ts work). */
  spawnWork(id: CoordinatorId, input: Input, pick: ModelPick): Promise<string>;
  now(): number;
  /** The app's read of the note `id` is stale: its anchor, where Show in work thread opens, was just found (contract.ts noteTag). */
  refreshNote(id: string): void;
  /** Runs `run` once, `ms` from now; the call cancels it. */
  later(ms: number, run: () => void): () => void;
  /** Aborts as the plugin is disposed: what the relay remembers goes with it. */
  signal: AbortSignal;
};

/**
 * What crew_reply came to: an answer posted in the user's turn; news sent as a message of its own,
 * or kept while a message of the user's is being answered. Or refused, as the work turn already
 * replied, the manager has no chat, or its chat isn't open yet.
 */
type Said = { kind: "posted" | "sent" | "kept" | "queued" | "already-said" | "no-chat" | "not-open" };

export type Relay = ReturnType<typeof createRelay>;

/** A chat's first words: its spawn's message is the plugin's, and only says the chat opened. */
const OPENED = "I'll talk with you here from now on. My history, and what I do between your messages, stay in my work thread: open it with Work thread, above the composer.";
/** What a work turn that read the user's message and wrote no words leaves in the chat, or one whose words can't be read. */
const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";
/** A failure of the work thread with no chat turn open, with bb's reason. */
const failed = (reason: string): string => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;
/** What Stop says when bb couldn't confirm it took back a message of the user's. */
const unconfirmed = (why: string): string => `I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: ${why}`;
/** What Stop says of the user's messages it couldn't take back from the work thread's queue. */
const stillQueued = (left: number): string =>
  left === 1 ? "I couldn't take back your message from my work thread's queue, so I'll still read it." : `I couldn't take back ${left} of your messages from my work thread's queue, so I'll still read them.`;
/** What Stop says of the user's messages bb gave up sending that it couldn't take out of the work thread's queue, with bb's word on the first. */
const stuckQueued = (stuck: readonly string[]): string =>
  stuck.length === 1
    ? `bb gave up sending your message, and I couldn't take it out of my work thread's queue: ${stuck[0]}`
    : `bb gave up sending ${stuck.length} of your messages, and I couldn't take them out of my work thread's queue: ${stuck[0]}`;
/** The answer in a chat its manager closed: the user turned its chat off, and maybe on again in a new one. */
const CLOSED = "This chat is closed, so your manager doesn't read what you send here. Open it from Regional Managers to talk to it.";
/** Continue's answer under a turn that failed on a message bb refused for the work thread. */
const NEVER_REACHED = "Your message never reached me, so Continue sent nothing to my work thread. Send it again to pass it on.";
/** What to do when the relay can't tell whether the user's message reached the work thread: it may wait in bb's queue there. */
const LOOK_FIRST = "Check my work thread: if your message isn't there or queued, send it again.";
/** Continue's answer when the relay holds nothing of the failed turn, as after a reload or a restart. */
const FORGOTTEN = `I can't tell what this Continue is for any more, so I sent nothing to my work thread. ${LOOK_FIRST}`;
/** What the chat says, ending its turn failed, when bb refused to start the work thread of a manager started in it. */
const workUnstarted = (why: string): string => `I couldn't start my work thread to read your message: ${why}. Press Continue to try again, or send it again.`;
/** What the chat says, ending its turn failed, when bb's answer to the work thread's spawn was lost: Continue finds a thread bb made, and spawns one only if there is none. */
const workUnconfirmed = (why: string): string => `I couldn't confirm that my work thread started to read your message: ${why}. Press Continue to check, and start it if it didn't.`;
/** Continue's answer when bb won't let the relay read what it is. */
const continueUnread = (why: string): string => `I couldn't tell what this Continue is for, so I sent nothing to my work thread: ${why}. ${LOOK_FIRST}`;
/** Where a work thread's reading starts as a chat's message spawns it: its first request, that message, and every one after. */
const WHOLE_LOG = 0;
/** The answer in a thread on a desk that is no manager's chat, as one started from bb's new-thread picker. */
const NOT_A_CHAT = "This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it.";

/**
 * How far apart the chat's turns end when the later one is news. why: bb's push plugin (bb 0.52,
 * push-notifications' coalesceMs, 2 s) holds a thread's first finished turn for 2 s and pushes only
 * the last one that finished meanwhile, so news ending sooner after a turn would take that turn's
 * push, or lose its own. Re-measure when bb's push plugin changes that window.
 */
const PUSH_SPACING = 2_500;

export function createRelay({ bb, store, views, bind, spawnWork, now, refreshNote, later, signal }: Deps) {
  /** Each desk's host, by desk id: a chat is answered through the desk it runs on. */
  const hosts = new Map<string, Host>();
  /** Each chat's state, by its thread; a quiet chat has none, but for a refusal the store kept. */
  const chats = new Map<string, ChatState>();
  /** Chats a signal couldn't settle, as bb couldn't be read: the tick settles them. A chat's facts are kept whether or not its settle reads. */
  const unsettled = new Set<string>();
  /** Chats whose last turn the relay closed as failed since it started: Continue goes on from what it holds of them, and from nothing else. */
  const closedFailed = new Set<string>();
  /** Chats bb has started or resumed a desk session for since the relay started: each can show what the relay emits. */
  const sessions = new Set<string>();
  /** When the relay last ended a turn in each chat, by its thread: news waits PUSH_SPACING after it. */
  const turnEnds = new Map<string, number>();
  /** Each manager's delivery due once news may end a turn again, by manager; the call cancels it. */
  const resumes = new Map<CoordinatorId, () => void>();
  signal.addEventListener("abort", () => {
    chats.clear();
    unsettled.clear();
    closedFailed.clear();
    sessions.clear();
    turnEnds.clear();
    for (const cancel of resumes.values()) cancel();
    resumes.clear();
  });
  const inTurn = serialBy<CoordinatorId>();
  const anchors = replyAnchors(bb, store, refreshNote);
  const news = createNews({ pluginId: bb.pluginId, store, now });

  // ---- what the chat shows ---------------------------------------------------------------------
  /** Shows `deltas` in the chat; never after the plugin is disposed, when the desk's host is gone. */
  function emit(deskId: string, threadId: string, deltas: readonly Delta[]): void {
    signal.throwIfAborted();
    hostOf(deskId).emit(threadId, deltas);
    if (deltas.some(({ kind }) => kind === "turn.boundary")) turnEnds.set(threadId, now());
  }

  function hostOf(deskId: string): Host {
    const host = hosts.get(deskId);
    if (host === undefined) throw new Error(`The desk ${deskId} has no bridge registered.`);
    return host;
  }

  /** Says `text` in a turn of its own: bb shows the chat unread, and pushes it. */
  const ownTurn = (deskId: string, threadId: string, before: readonly Delta[], text: string): void =>
    emit(deskId, threadId, [...before, { kind: "turn.open" }, ...said(newKey(), text), { kind: "turn.boundary", status: "completed" }]);

  // why a refusal from the store: Continue declines it after a reload or a restart too, when the relay holds nothing of the chat.
  const stateOf = (chat: Chat): ChatState => chats.get(chat.threadId) ?? { ...QUIET, refused: store.chatRefusal(chat.coordinatorId) };
  const isOpen = (chat: Chat): boolean => stateOf(chat).open;

  /** One step of the chat on `event`, shown. */
  const apply = (chat: Chat, event: ChatEvent): void => show(chat, step(stateOf(chat), event), []);

  /**
   * Keeps the step's state, its refusal in the store too, and shows it, in order: the turn opening,
   * each fallback's note (one per fallback, kept already; null: no words, or too large to read), its
   * close; then a failure as a turn of its own.
   */
  function show(chat: Chat, next: ChatStep, fallbacks: readonly (Note | null)[]): void {
    const { state } = next;
    const held = turnOf(chat);
    keepRefusal(chat, state.refused);
    if (next.close?.kind === "failed") closedFailed.add(chat.threadId);
    else if (next.opened) closedFailed.delete(chat.threadId);
    const quiet = !state.open && state.queued.size === 0 && state.blockedBy === null && !state.failing && state.refused === null;
    if (quiet) chats.delete(chat.threadId);
    else chats.set(chat.threadId, state);
    const deltas: Delta[] = [
      ...(next.opened ? [{ kind: "turn.open" } as const] : []),
      ...fallbacks.flatMap((note) => (note === null ? said(newKey(), NO_WORDS) : saidNote(note))),
      ...(next.close === null ? [] : [boundary(next.close)]),
      // why a message, not bb's failure row: that row offers Continue, which re-submits the user's last message, answered long ago.
      ...(next.failure === null ? [] : [{ kind: "turn.open" } as const, ...said(newKey(), failed(next.failure)), { kind: "turn.boundary", status: "completed" } as const]),
    ];
    if (deltas.length > 0) emit(chat.deskId, chat.threadId, deltas);
    // why with the close: the news written while the user's message was answered goes out after the answer.
    // why also as a card is left holding the turn: the user's part of it closed, and its news goes out above the card.
    if ((next.close !== null && !state.open) || (held === "reading" && holderOf(state) === "card")) sendClosing(chat);
  }

  /**
   * Sends the waiting news as the chat's turn closes, or the user's part of it as a card is left
   * holding it, above the card: each note a message of its own, in the order written. With a pointer to a cap question owed, the news waits for it to
   * be judged on the issues' views first, in the manager's serial path right after this step, which
   * can't await them: so the pointer, if it still waits, goes out with the rest (CN06 3). A judgment
   * that changes kept overtaking sends the news without it; the pointer follows from the next delivery.
   */
  function sendClosing(chat: Chat): void {
    if (!store.owedPointers(chat.coordinatorId).some(({ cap }) => cap !== null)) return void sendDue(chat, false, true);
    const sending = inTurn(chat.coordinatorId, async () => {
      const caps = await capsJudged(chat);
      // why the turn read again: a message the user sent meanwhile holds the news for its own close.
      if (store.chat(chat.coordinatorId)?.threadId !== chat.threadId) return;
      sendDue(chat, turnOf(chat) === "reading", caps);
    });
    leftForTick(chat.threadId, sending);
  }

  /** What holds the chat's turn: the user's message, a question's card, or nothing (chat-turn.ts holderOf). */
  const turnOf = (chat: Chat): ReturnType<typeof holderOf> => holderOf(stateOf(chat));

  /**
   * Whether a message of the user's is being answered now, and the owed cap pointers judged. why a
   * message on its way counts: the user just sent it, and the news goes after its answer, as its turn closes.
   */
  async function chatNow(chat: Chat): Promise<{ answering: Answering; caps: CapsJudged }> {
    const [arriving, caps] = await Promise.all([messageArriving(bb, chat.threadId), capsJudged(chat)]);
    return { answering: turnOf(chat) === "reading" || (turnOf(chat) === "none" && arriving), caps };
  }

  /**
   * Judges the questions at an issue's cap the chat owes a pointer to on the issues' views now: one
   * whose issue closed lapsed (rounds/cap.ts stillWaits), and its pointer is taken back. Whether it
   * judged them; false when changes kept overtaking the read, and they wait for the next delivery.
   */
  async function capsJudged(chat: Chat): Promise<CapsJudged> {
    const caps = store.owedPointers(chat.coordinatorId).filter(({ cap }) => cap !== null);
    if (caps.length === 0) return true;
    const lapsed = (current: readonly IssueView[]) => caps.filter((asked) => current.some(({ issue, status }) => issue.id === asked.issueId && !stillWaits(asked, isClosed(status))));
    const judged = await views.whileCurrent(chat.coordinatorId, (current) => store.dropPointers(chat.coordinatorId, lapsed(current).map(({ id }) => id)));
    return judged !== null;
  }

  /**
   * Sends the chat's due news, each note a message: into the turn open in the chat (a card holds it),
   * each with a push of its own, as that turn won't end until the card settles; else each in a turn
   * of its own, ending PUSH_SPACING after the chat's last turn ended, with the rest left for a
   * delivery once it may. The notes sent.
   */
  function sendDue(chat: Chat, answering: Answering, caps: CapsJudged): readonly News[] {
    const intoOpenTurn = isOpen(chat);
    const { posted, resumeAt } = news.send(chat, answering, caps, (note) => showNews(chat, note), () => nextTurnAt(chat, intoOpenTurn));
    if (resumeAt !== null) resumeAfter(chat.coordinatorId, resumeAt);
    if (intoOpenTurn) for (const note of posted) pushAboveCard(chat, note);
    return posted;
  }

  /** When news may next end a turn in the chat: any time when it shows into the open turn, which it doesn't end; else PUSH_SPACING after the chat's last turn ended. */
  const nextTurnAt = (chat: Chat, intoOpenTurn: boolean): number => (intoOpenTurn ? Number.NEGATIVE_INFINITY : (turnEnds.get(chat.threadId) ?? Number.NEGATIVE_INFINITY) + PUSH_SPACING);

  /** Pushes news shown into the turn a card holds open (news-push.ts). A push that fails is logged: the message shows all the same. */
  function pushAboveCard(chat: Chat, note: News): void {
    void pushNews(bb, chat.threadId, visibleText(note.summary), signal).catch((error: unknown) => bb.log.warn(`Couldn't push a message of news shown above a question card in ${chat.threadId}; it shows in the chat: ${messageOf(error)}`));
  }

  /** Delivers the manager's due news at `at`, once, replacing a delivery already set for it. */
  function resumeAfter(id: CoordinatorId, at: number): void {
    resumes.get(id)?.();
    const cancel = later(Math.max(0, at - now()), () => {
      resumes.delete(id);
      unwaited(deliver(id));
    });
    resumes.set(id, cancel);
  }

  /**
   * Shows a note of news as a message of its own: into the turn open in the chat, or in a turn of its
   * own, which bb shows unread and pushes. why keyed by its id: a retry after a crash between the
   * emit and the store's write names the same item.
   */
  function showNews(chat: Chat, note: News): void {
    const message = said({ providerItemId: `news-${note.id}` }, newsMarkdown(note));
    emit(chat.deskId, chat.threadId, isOpen(chat) ? message : [{ kind: "turn.open" }, ...message, { kind: "turn.boundary", status: "completed" }]);
  }

  /**
   * The Chat switch going off, in the manager's serial path: all of its chat's waiting news goes out
   * first, due or not, each note a message of its own, then `drop` closes the chat. why in
   * this path: a reply landing between the two would be kept for a chat that no longer takes it. A
   * send that fails closes nothing, and the news still waits for the next try.
   */
  const closeChat = (id: CoordinatorId, drop: () => void): Promise<void> =>
    inTurn(id, async () => {
      const chat = store.chat(id);
      if (chat !== null) postWaiting(chat, await capsJudged(chat));
      drop();
    });

  /** Sends all of the chat's waiting news; refused, with bb's reason, when the chat can't take it. */
  function postWaiting(chat: Chat, caps: CapsJudged): void {
    try {
      news.flush(chat, caps, (note) => showNews(chat, note));
    } catch (error) {
      throw new Refusal({ code: "conflict", message: `The news waiting in its chat couldn't be posted there, so the chat stays on. Try again: ${messageOf(error)}` });
    }
  }

  /** Sends the manager's due news, in its serial path. */
  const deliver = (id: CoordinatorId): Promise<void> =>
    withChat(
      id,
      async (chat) => {
        const { answering, caps } = await chatNow(chat);
        sendDue(chat, answering, caps);
      },
      undefined,
    );

  /** Keeps the chat's refusal in the store as it changes, so Continue finds it once the relay has forgotten the chat. */
  function keepRefusal(chat: Chat, refused: Refused | null): void {
    if (refused?.reason !== stateOf(chat).refused?.reason) store.keepChatRefusal(chat.coordinatorId, refused);
  }

  /** Forgets all the relay holds of the chat in `threadId`. */
  function forget(threadId: string): void {
    chats.delete(threadId);
    sessions.delete(threadId);
    unsettled.delete(threadId);
    closedFailed.delete(threadId);
  }

  // ---- finding the manager ----------------------------------------------------------------------
  /** The manager whose chat the thread is; null: the thread is no manager's chat. */
  async function managerOfChat(threadId: string): Promise<CoordinatorId | null> {
    if (store.roleOfThread(threadId) === null) await bind(threadId);
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" ? role.coordinatorId : null;
  }

  /** Whether the thread is the chat its manager has now, with or without a work thread. */
  function isManagersChat(threadId: string): boolean {
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" && store.chatOf(role.coordinatorId)?.threadId === threadId;
  }

  /** Runs `act` on the manager's chat while it holds the manager's serial path; nothing when it has none. */
  const withChat = <T>(id: CoordinatorId, act: (chat: Chat) => T | Promise<T>, none: T): Promise<T> =>
    inTurn(id, () => {
      const chat = store.chat(id);
      return chat === null ? none : act(chat);
    });

  /** Work bb's events and the desk's bridge set going without waiting on it: a failure is logged. */
  const unwaited = (work: Promise<unknown>): void =>
    void work.catch((error: unknown) => bb.log.warn(`A manager's chat missed an update; its next message or reply goes on from bb's state, and the tick settles it: ${messageOf(error)}`));

  // ---- the user's side: what the desk's bridge calls --------------------------------------------
  /** What the user sent in the chat on `deskId`, on `pick`: forwarded to the work thread, moved to that pick first, which holds the chat's turn open. */
  async function message(deskId: string, threadId: string, input: Input, clientRequestId: string, pick: ModelPick): Promise<void> {
    const accepted: Delta = { kind: "input.accepted", clientRequestId };
    const id = await managerOfChat(threadId);
    if (id === null) return ownTurn(deskId, threadId, [accepted], NOT_A_CHAT);
    await inTurn(id, async () => {
      // why a chat of the manager's that isn't its chat: the user turned the chat off, or off and on again, which closed it.
      if (store.chatOf(id)?.threadId !== threadId) return ownTurn(deskId, threadId, [accepted], CLOSED);
      sessions.add(threadId);
      const chat = store.chat(id);
      // why bb's own notices go no further, and never start a work thread: the one a chat gets is that a thread moved under it (chat/lifecycle/chats.ts).
      // why only accepted into an open turn: bb steers it into the turn reading the user's message, which must stay open until that turn ends.
      if (await isBbNotice(bb, threadId, input, clientRequestId)) return emit(deskId, threadId, chat !== null && isOpen(chat) ? [accepted] : [accepted, { kind: "turn.open" }, { kind: "turn.boundary", status: "completed" }]);
      if (chat === null) return startWork({ coordinatorId: id, threadId, deskId }, accepted, () => startingInput(threadId, input, clientRequestId), pick);
      if (!isPluginOnly(input)) {
        emit(deskId, threadId, [accepted]);
        apply(chat, { kind: "asked" });
        return forward(chat, pick, "message", () => sendAnew(chat, input));
      }
      // why the plugin's own text is either: the chat's spawn message, as the switch gives a chat, or bb's Continue of a failed turn.
      // why a read bb refuses is said, not thrown: bb ends the Continue's turn only on what the desk says.
      const retry = await continueOf(bb, threadId, clientRequestId).catch((error: unknown) => continueUnread(messageOf(error)));
      if (typeof retry === "string") return ownTurn(deskId, threadId, [accepted], retry);
      if (retry === null) return ownTurn(deskId, threadId, [accepted], OPENED);
      const declined = declinedContinue(chat);
      if (declined !== null) return ownTurn(deskId, threadId, [accepted], declined);
      emit(deskId, threadId, [accepted]);
      await forward(chat, pick, "continue", () => continued(chat, () => originalOf(bb, threadId, retry)));
    });
  }

  /**
   * Starts the work thread of a manager started in its chat, which has none yet, as the chat passes
   * on a message of the user's: spawned with that message (`inputOf`), on `pick`, the model and level
   * the chat's picker sent it on (none: the start's), and the chat's turn then reads it from that
   * first request, open until the work turn that read it ends. A spawn bb refuses ends the chat's
   * turn failed, saying why; Continue under it, or the user's next message, starts it again with its own.
   */
  async function startWork(thread: ChatThread, accepted: Delta, inputOf: () => Promise<Input>, pick: ModelPick): Promise<void> {
    emit(thread.deskId, thread.threadId, [accepted]);
    const unstarted = await spawnedWork(thread, inputOf, pick);
    if (unstarted !== null) {
      bb.log.warn(`Could not start the work thread of ${thread.coordinatorId}: ${unstarted}`);
      return emit(thread.deskId, thread.threadId, [{ kind: "turn.open" }, ...said(newKey(), unstarted), { kind: "turn.boundary", status: "failed", error: { message: unstarted } }]);
    }
    const chat = store.chat(thread.coordinatorId);
    if (chat === null) throw new Error(`The work thread of ${thread.coordinatorId} was spawned but isn't bound.`);
    apply(chat, { kind: "forwarded", delivery: { kind: "sent", after: WHOLE_LOG } });
    await settle(chat, null);
  }

  /**
   * Spawns the work thread with the message `inputOf` reads, on `pick`; what the chat says when it
   * didn't start (null: it is bound, reading the message). why the binding is read after a spawn
   * that threw: bb's thread.created binds a thread whose spawn answer was lost on the way, and it
   * reads the message now. One bb answered no to never started; one whose answer was lost may have,
   * so the chat says only that it couldn't confirm it.
   */
  async function spawnedWork(thread: ChatThread, inputOf: () => Promise<Input>, pick: ModelPick): Promise<string | null> {
    let input: Input;
    try {
      if (pick.reasoningLevel !== undefined && !isManagerLevel(pick.reasoningLevel)) throw new Error(`a manager doesn't run on ${pick.reasoningLevel} reasoning. Pick Medium or higher in the chat's picker.`);
      input = await inputOf();
      ensureReadable(input);
    } catch (error) {
      return workUnstarted(messageOf(error));
    }
    try {
      await spawnWork(thread.coordinatorId, input, pick);
      return null;
    } catch (error) {
      if (store.chat(thread.coordinatorId) !== null) return null;
      return spawnRefused(error) ? workUnstarted(messageOf(error)) : workUnconfirmed(messageOf(error));
    }
  }

  /**
   * The message a work thread still to start is spawned with: the user's own, as the desk handed it
   * over; for bb's Continue under a start that failed, the message it re-submits. A Continue bb
   * won't let the relay read, or whose message it no longer lists, is refused, said as the start's failure.
   */
  async function startingInput(threadId: string, input: Input, clientRequestId: string): Promise<Input> {
    if (!isPluginOnly(input)) return input;
    const retry = await continueOf(bb, threadId, clientRequestId);
    const original = retry === null ? null : await originalOf(bb, threadId, retry);
    if (original === null) throw new Error("bb no longer shows the message this retries, so send it again");
    return original;
  }

  /** Whether the chat can show what the relay emits: bb started or resumed its desk session, or it has a turn on record. why both: a session bb started is the relay's to know, and bb restores none from its memory. */
  const canShow = async (chat: Chat): Promise<boolean> => sessions.has(chat.threadId) || (await latestTurnSeq(bb, chat.threadId)) !== null;

  /**
   * Why Continue sends nothing to the work thread, said instead; null: it continues. why nothing on
   * a refused message: it never reached the work thread, and bb's Continue names the chat's last
   * request, which a work turn may already have answered. why nothing on a turn the relay didn't
   * close as failed since it started, as after a reload: it no longer holds what that turn read, or
   * what bb still queues of it.
   */
  function declinedContinue(chat: Chat): string | null {
    if (stateOf(chat).refused !== null) return NEVER_REACHED;
    return closedFailed.has(chat.threadId) ? null : FORGOTTEN;
  }

  /** A seq of the work thread every request bb records from now on comes after. Read before a send or retry, as bb's answer names no seq for a queued row or a retry. */
  const boundOf = (chat: Chat): Promise<number> => requestBound(bb, chat.workThreadId);

  const send = (chat: Chat, input: Input): Promise<Sent> => bb.sdk.threads.send({ threadId: chat.workThreadId, input, mode: "queue-if-active" });

  /** Sends the user's message to the work thread as a request of its own, behind any turn it runs. */
  async function sendAnew(chat: Chat, input: Input): Promise<Delivery> {
    ensureReadable(input);
    const after = await boundOf(chat);
    return deliveryOf(await send(chat, input), { kind: "message", after });
  }

  /**
   * bb's Continue under a chat turn a failure closed: bb retries the failed work turn while that
   * failure still stands (it continues it, or sends its message again when the provider never took
   * it), and drains the user's queued messages once it completes; once the work thread has moved
   * on, the message the user's Continue names, read then with `original`, is sent again as they
   * wrote it.
   */
  async function continued(chat: Chat, original: () => Promise<Input | null>): Promise<Delivery> {
    const blocked = stateOf(chat).blockedBy;
    const after = await boundOf(chat);
    const row: Row = blocked?.read === false ? { kind: "wake" } : { kind: "message", after };
    const retried = blocked === null ? null : await retryFailed(chat, blocked.request, row);
    if (retried !== null) return retried;
    const input = await original();
    if (input === null) throw new Error("bb no longer shows the message this retries, so send it again.");
    return deliveryOf(await send(chat, input), { kind: "message", after });
  }

  /** bb's retry of the work thread's failed turn by its request, the chat waiting on it as `row`; null: bb answers it no longer stands, as the work thread moved on. */
  async function retryFailed(chat: Chat, turnRequestId: string, row: Row): Promise<Delivery | null> {
    try {
      const retried = await bb.sdk.threads.retry({ threadId: chat.workThreadId, turnRequestId });
      if (retried.delivery === "queued") return { kind: "queued", id: queuedMessageIdSchema.parse(retried.queuedMessageId), row };
      return row.kind === "message" ? { kind: "sent", after: row.after } : { kind: "ahead" };
    } catch (error) {
      if (noFailedTurnSchema.safeParse(error).success) return null;
      throw error;
    }
  }

  /**
   * Moves the work thread to the user's pick, then passes their message on to it with `deliver`,
   * behind any turn it runs, and holds the chat's turn open for it. A pick bb refuses for the work
   * thread passes nothing on. `what`: a new message of the user's, which bb's refusal of leaves a
   * refusal Continue takes no further; or a Continue's retry, whose failure leaves the failed work
   * turn for the next Continue to retry.
   */
  async function forward(chat: Chat, pick: ModelPick, what: "message" | "continue", deliver: () => Promise<Delivery>): Promise<void> {
    try {
      await picked(chat, pick);
      apply(chat, { kind: "forwarded", delivery: await deliver() });
    } catch (error) {
      // why said in the chat: bb refused the message, so no work turn will answer it; any turn open goes on for the messages before it.
      // why a message before the failed boundary: bb's failure row shows no reason (bb 0.52), and Continue on it sends the message again.
      const why = `I couldn't pass that on to my work thread: ${messageOf(error)}`;
      if (isOpen(chat)) emit(chat.deskId, chat.threadId, said(newKey(), why));
      else emit(chat.deskId, chat.threadId, [{ kind: "turn.open" }, ...said(newKey(), why), { kind: "turn.boundary", status: "failed", error: { message: why } }]);
      if (what === "message") apply(chat, { kind: "refused", reason: why });
    }
  }

  /**
   * The work thread runs on the user's pick from now on. why its update, not the send's options: bb
   * keeps only a thread's own model as it wakes, so the plugin's wakes after this message run on the
   * pick too. why every message, picked or not: bb sends the chat's model with each, and an update
   * to the model the work thread runs on changes nothing. why a level below Medium is refused: no
   * manager runs on one; the picker offers none, but `bb thread tell --model` can send any.
   */
  async function picked(chat: Chat, { model, reasoningLevel }: ModelPick): Promise<void> {
    if (reasoningLevel !== undefined && !isManagerLevel(reasoningLevel)) throw new Error(`a manager doesn't run on ${reasoningLevel} reasoning. Pick Medium or higher in the chat's picker.`);
    if (model === undefined) return;
    await bb.sdk.threads.update({ threadId: chat.workThreadId, model, ...(reasoningLevel === undefined ? {} : { reasoningLevel }) });
  }

  /**
   * Stop in the chat: takes back the user's messages still queued in the work thread, stops the work
   * thread only when a read shows a request of theirs unended, and leaves any other running turn
   * alone; then ends the chat's turn as interrupted. It settles the chat first, so a request of
   * theirs that ended unread is accounted for. why it always ends: bb ends the turn whatever the desk
   * answers, so what couldn't be taken back, taken out or confirmed is said in the chat.
   */
  async function stop(threadId: string): Promise<void> {
    const id = await managerOfChat(threadId);
    if (id === null) return;
    await withChat(
      id,
      async (chat) => {
        if (!isOpen(chat)) return;
        // why the chat as Stop began: the settle may close the turn (bb gave up on one row), clearing its floor, while the work thread still reads a later message and other rows are still the user's to take back.
        const began = stateOf(chat);
        const { takeBack, stopWork } = stopping(began);
        const stuck = await settle(chat, null).catch((error: unknown) => {
          bb.log.warn(`Could not read ${chat.workThreadId} as the chat was stopped; Stop goes on from what the chat holds: ${messageOf(error)}`);
          return [];
        });
        const state = stateOf(chat);
        const taken = await takeBackQueued(chat, takeBack.filter((row) => state.queued.has(row)));
        const reading = stopWork ? await readingNow(chat, began) : { reading: false, note: null };
        const unstopped = reading.reading ? await stopWorkTurn(chat) : null;
        const notes = [stuck.length === 0 ? null : stuckQueued(stuck), taken.note, reading.note, unstopped].filter((note) => note !== null);
        if (!state.open) return notes.length === 0 ? undefined : ownTurn(chat.deskId, chat.threadId, [], notes.join(" "));
        if (notes.length > 0) emit(chat.deskId, chat.threadId, said(newKey(), notes.join(" ")));
        apply(chat, { kind: "stopped", left: new Set(taken.left) });
      },
      undefined,
    );
  }

  /**
   * Deletes each message from the work thread's queue: bb's answer confirms one it took back. The
   * ones bb refused stay the chat's, and what it says of them comes from the queue read again:
   * listed, they'll still be read; else, or when the queue can't be read, it couldn't confirm.
   */
  async function takeBackQueued(chat: Chat, ids: readonly QueuedMessageId[]): Promise<{ left: readonly QueuedMessageId[]; note: string | null }> {
    const refused: { id: QueuedMessageId; why: string }[] = [];
    for (const queuedMessageId of ids) await bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId }).catch((error: unknown) => refused.push({ id: queuedMessageId, why: messageOf(error) }));
    const left = refused.map(({ id }) => id);
    if (refused.length === 0) return { left, note: null };
    try {
      const queue = new Set((await bb.sdk.threads.queuedMessages.list({ threadId: chat.workThreadId })).map(({ id }) => id));
      const unlisted = refused.find(({ id }) => !queue.has(id));
      return { left, note: unlisted === undefined ? stillQueued(left.length) : unconfirmed(unlisted.why) };
    } catch (error) {
      return { left, note: unconfirmed(messageOf(error)) };
    }
  }

  /**
   * Whether a read during this Stop shows a request of the user's after the floor unended, so the
   * running work turn reads their message. why a read, not the floor alone: a failed read may have
   * left the floor behind an ended request, with a wake running now. With no read, it leaves the
   * running turn alone and says so.
   */
  async function readingNow(chat: Chat, state: ChatState): Promise<{ reading: boolean; note: string | null }> {
    try {
      return { reading: await readsUsersMessage(bb, chat.workThreadId, state), note: null };
    } catch (error) {
      return { reading: false, note: `I couldn't confirm whether my work turn is reading your message, so I left it running: ${messageOf(error)}` };
    }
  }

  /** Stops the work thread's running turn; what to say when bb refused (null: stopped). */
  async function stopWorkTurn(chat: Chat): Promise<string | null> {
    try {
      await bb.sdk.threads.stop({ threadId: chat.workThreadId });
      return null;
    } catch (error) {
      return `I couldn't stop my work turn, so it may still answer you: ${messageOf(error)}`;
    }
  }

  // ---- the manager's side: its tools ------------------------------------------------------------
  /**
   * crew_reply from the manager's work thread: one note per work turn, its images already copied in
   * (`files`), recorded with the work turn it was written in, which also refuses a second reply in
   * that turn. A work turn that read the user's message answers it, posted at once into the chat's
   * open turn as its summary and, when it has more, the directive line its Details row draws from
   * (note.ts messageMarkdown). Any other is news, a message of its own, kept and sent at once unless
   * a message of the user's is being answered (reply/news.ts).
   * why an open turn is settled first: an earlier message's work turn may have
   * ended unread, and its words come before this answer; a read that fails fails the call, which the
   * manager makes again. why the id is minted here: bb gives a tool call no id of its own.
   */
  function reply(id: CoordinatorId, written: Written, files: readonly CopiedFile[]): Promise<Said> {
    return withChat(
      id,
      async (chat): Promise<Said> => {
        // why: bb drops what a desk emits into a thread that has no provider session, which a chat gets with its first turn.
        if (!(await canShow(chat))) return { kind: "not-open" };
        const workTurnSeq = await latestTurnSeq(bb, chat.workThreadId);
        if (workTurnSeq === null) throw new Error(`${chat.workThreadId} called crew_reply with no turn of its own listed.`);
        const { started, steered, readsUsers } = await requestsOfTurn(bb, chat.workThreadId, workTurnSeq, stateOf(chat).retried);
        if (isOpen(chat)) await settle(chat, null);
        const anchorSeq = started?.shown === true ? started.seq : null;
        const spoke: ChatEvent = { kind: "spoke", requests: [...(started === null ? [] : [started.seq]), ...steered] };
        // why bb's state before the note is kept: a read that fails fails the call, and the manager's retry must not find the turn already replied.
        const { answering, caps } = await chatNow(chat);
        if (isOpen(chat) && readsUsers) return answered(chat, noteOf(chat, written), { workTurnSeq, anchorSeq, files }, spoke);
        const note = newsOf(chat, written, now());
        if (!store.recordNote({ note, chat, workTurnSeq, anchorSeq, at: note.at, files })) return { kind: "already-said" };
        apply(chat, spoke);
        const sent = sendDue(chat, answering, caps);
        if (sent.some(({ id: sentId }) => sentId === note.id)) return { kind: "sent" };
        return { kind: answering ? "kept" : "queued" };
      },
      { kind: "no-chat" },
    );
  }

  /**
   * Posts the manager's answer into the user's open turn, recorded as its work turn's reply. News
   * waiting goes out after it, each note a message of its own, as the turn closes. why recorded and
   * shown in one transaction: a show that throws leaves the reply unrecorded, so the manager's retry posts it.
   */
  function answered(chat: Chat, note: Note, turn: { workTurnSeq: number; anchorSeq: number | null; files: readonly CopiedFile[] }, spoke: ChatEvent): Said {
    if (!store.recordAnswer({ note, chat, ...turn, at: now() }, () => emit(chat.deskId, chat.threadId, saidNote(note)))) return { kind: "already-said" };
    apply(chat, spoke);
    return { kind: "posted" };
  }

  /** crew_end_turn, or a question asked in the chat: the manager spoke for its turn without crew_reply, so that turn's words are never posted. */
  const endedQuietly = (id: CoordinatorId): Promise<void> => withChat(id, (chat) => ofWorkTurn(chat, (requests) => ({ kind: "spoke", requests })), undefined);

  /** crew_reply refused what the manager wrote: if its turn ends with no reply accepted, the fallback posts this instead of the turn's last words. */
  const tried = (id: CoordinatorId, written: Written): Promise<void> => withChat(id, (chat) => ofWorkTurn(chat, (requests) => ({ kind: "tried", requests, written })), undefined);

  /** Applies to the chat what the manager did in the work turn running now, `event` given the user's requests that turn read; nothing when it has no turn. */
  async function ofWorkTurn(chat: Chat, event: (requests: readonly number[]) => ChatEvent): Promise<void> {
    const workTurnSeq = await latestTurnSeq(bb, chat.workThreadId);
    if (workTurnSeq === null) return;
    const { started, steered } = await requestsOfTurn(bb, chat.workThreadId, workTurnSeq, stateOf(chat).retried);
    apply(chat, event([...(started === null ? [] : [started.seq]), ...steered]));
  }

  /**
   * A question on no issue, in the manager's chat: its context (null: none) as a note, kept so its
   * Details row opens, then bb's card, which holds the chat's turn open, opening one when none is,
   * until it settles. Resolves with the user's answer; "set-aside" when bb rejected the card (Stop,
   * its Cancel, a reload), or the chat can't show it yet (it has no first turn, or its start's chat
   * no thread yet), when it shows as the chat opens; "no-chat" when the manager has none.
   */
  async function ask(id: CoordinatorId, context: Written | null, payload: CardPayload): Promise<CardAnswer | "set-aside" | "no-chat"> {
    const shown = await withChat<Chat | "set-aside" | "no-chat">(
      id,
      async (chat) => {
        // why: bb drops what a desk emits into a thread that has no provider session, which a chat gets with its first turn.
        if (!(await canShow(chat))) return "set-aside";
        const note = context === null ? null : noteOf(chat, context);
        // why no anchor: a question's context opens the work thread unanchored, as the plugin's own lines do.
        if (note !== null) store.insertNotes([{ note, anchorSeq: null }]);
        apply(chat, { kind: "card-shown" });
        if (note !== null) emit(chat.deskId, chat.threadId, saidNote(note));
        return chat;
      },
      "no-chat",
    );
    if (typeof shown === "string") return shown;
    try {
      return await hostOf(shown.deskId).requestInteraction({ threadId: shown.threadId, providerTurnId: null, payload });
    } catch (error) {
      bb.log.warn(`A question's card in the chat ${shown.threadId} was set aside; it stays under Needs you: ${messageOf(error)}`);
      return "set-aside";
    } finally {
      await withChat(id, (chat) => apply(chat, { kind: "card-settled" }), undefined);
    }
  }

  /** Says `text` in the manager's chat: into its open turn, or a turn of its own, which bb shows unread and pushes. */
  const notice = (id: CoordinatorId, text: string): Promise<void> =>
    withChat(id, (chat) => (isOpen(chat) ? emit(chat.deskId, chat.threadId, said(newKey(), text)) : ownTurn(chat.deskId, chat.threadId, [], text)), undefined);

  // ---- bb's signals about the work thread -------------------------------------------------------
  /**
   * Settles the chat from bb's state of its work thread now: reads it, steps, reads the last words
   * of each work turn that ended with nobody speaking for it, and shows the step. why every signal
   * and the tick come here: a read that throws changes nothing, and the next one runs the same
   * code on bb's state then, so a missed or failed signal is never lost. `announced`: the reason
   * bb gave as it announced a failure (thread.failed). Answers bb's refusal of each row it gave up
   * on that it couldn't take out of the work thread's queue.
   */
  async function settle(chat: Chat, announced: string | null): Promise<string[]> {
    const state = stateOf(chat);
    const work = await readWork(bb, chat.workThreadId, state, announced);
    const next = step(state, { kind: "work", now: work });
    const fallbacks: (Anchored | null)[] = [];
    for (const fallback of next.fallbacks) fallbacks.push(await fallbackOf(chat, fallback));
    signal.throwIfAborted();
    store.insertNotes(fallbacks.filter((kept) => kept !== null));
    show(chat, next, fallbacks.map((kept) => kept?.note ?? null));
    unsettled.delete(chat.threadId);
    const stuck: string[] = [];
    for (const { id } of work.gaveUp) {
      const refused = await takeOut(chat, id);
      if (refused !== null) stuck.push(refused);
    }
    return stuck;
  }

  /**
   * What the chat shows for a work turn that ended with no reply, as a note opening the work thread
   * on that turn: the reply it tried to send, refused, at the user's message the turn read; else its
   * last words, at those words; null: it wrote no words, or too many for bb to read.
   */
  async function fallbackOf(chat: Chat, fallback: Fallback): Promise<Anchored | null> {
    if (fallback.tried !== null) return { note: noteOf(chat, noteOfRefused(fallback.tried)), anchorSeq: fallback.request };
    const words = await lastWords(bb, chat.workThreadId, fallback).catch(tooLargeWords(chat));
    return words === null ? null : { note: noteOf(chat, fallbackNote(words.text)), anchorSeq: words.seq };
  }

  /** A turn's last words bb refuses to read as too large (413) give none, logged: they never will read. Any other failure is thrown, for the next settle to read again. */
  const tooLargeWords =
    (chat: Chat) =>
    (error: unknown): null => {
      if (!tooLargeSchema.safeParse(error).success) throw error;
      bb.log.warn(`Could not read the last words of a turn of ${chat.workThreadId}, too large for bb to answer; the chat says it ended without a reply: ${messageOf(error)}`);
      return null;
    };

  /** A message bb gave up sending is taken out of the work thread's queue, where it would never run; bb's refusal, logged (null: taken out). */
  const takeOut = (chat: Chat, id: QueuedMessageId): Promise<string | null> =>
    bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId: id }).then(
      () => null,
      (error: unknown) => {
        bb.log.warn(`Could not take the failed message ${id} out of the queue of ${chat.workThreadId}; it stays there, failed: ${messageOf(error)}`);
        return messageOf(error);
      },
    );

  /** Settles the manager's chat while it holds the path, unwaited for; a chat it couldn't settle is left for the tick. */
  const settleUnwaited = (chatThreadId: string, id: CoordinatorId, announced: string | null): void => leftForTick(chatThreadId, withChat(id, async (chat) => void (await settle(chat, announced)), undefined));

  /** A settle run unwaited for: a chat it couldn't settle is left for the tick. */
  function leftForTick(chatThreadId: string, settling: Promise<void>): void {
    unwaited(settling.catch((error: unknown) => {
      if (!signal.aborted) unsettled.add(chatThreadId);
      throw error;
    }));
  }

  /** The chat whose work thread is `workThreadId`, with its manager; null for any other thread. */
  function chatOfWork(workThreadId: string): { id: CoordinatorId; chat: Chat } | null {
    const role = store.roleOfThread(workThreadId);
    const chat = role?.kind === "coordinator" ? store.chat(role.coordinatorId) : null;
    return role?.kind === "coordinator" && chat?.workThreadId === workThreadId ? { id: role.coordinatorId, chat } : null;
  }

  /**
   * bb's word of a row in a work thread's queue: applied to its chat as a fact, in the chat's serial
   * path with no read, then settled, when the chat waits on that row. why found by the row's
   * thread, not by the rows the chat waits on now: the send that queued it may still hold the path,
   * and the fact must wait for it.
   */
  const heardOfRow =
    (kind: "dispatched" | "cancelled") =>
    ({ entry }: RowEvent): void => {
      const work = chatOfWork(entry.threadId);
      if (work === null) return;
      const id = queuedMessageIdSchema.parse(entry.id);
      const settling = withChat(
        work.id,
        async (chat) => {
          if (!stateOf(chat).queued.has(id)) return;
          apply(chat, { kind, id });
          await settle(chat, null);
        },
        undefined,
      );
      leftForTick(work.chat.threadId, settling);
    };

  bb.events.on("message.dispatched", heardOfRow("dispatched"));
  bb.events.on("message.cancelled", heardOfRow("cancelled"));
  bb.events.on("thread.idle", ({ thread }) => {
    const work = chatOfWork(thread.id);
    if (work === null) return;
    // why unwaited: the chat's turn never waits on anchoring, and a reply anchoring missed is tried again at the next idle.
    unwaited(anchors.atTurnEnd(thread.id));
    settleUnwaited(work.chat.threadId, work.id, null);
  });
  bb.events.on("thread.failed", ({ thread, error }) => {
    const work = chatOfWork(thread.id);
    if (work !== null) settleUnwaited(work.chat.threadId, work.id, error);
  });

  return {
    /** A desk's bridge registered with its host. */
    attach: (deskId: string, host: Host): void => void hosts.set(deskId, host),
    /** What the user sent in a chat, handled unwaited for: bb waits on the bridge only for acceptance. */
    message: (deskId: string, threadId: string, input: Input, clientRequestId: string, pick: ModelPick): void => unwaited(message(deskId, threadId, input, clientRequestId, pick)),
    stop,
    /**
     * bb resumed a desk thread's session, as after a restart or a reload: the chat it is comes back
     * from the store (bound from its ticket, if bb's answer to its spawn never bound it). Nothing of
     * the relay's memory carries over but a refusal, which the store keeps for Continue.
     */
    resumed: async (threadId: string): Promise<void> => {
      // why bound first: the tick forgets the session of a thread that is no manager's chat, as an unbound one would read.
      try {
        await managerOfChat(threadId);
      } finally {
        sessions.add(threadId);
      }
    },
    /** bb restarted or reloaded the desk: it ends these chats' open turns as interrupted, and the relay forgets them, then restores each chat from the store. */
    async recovered(threadIds: readonly string[]): Promise<void> {
      threadIds.forEach((threadId) => chats.delete(threadId));
      await Promise.all(threadIds.map((threadId) => managerOfChat(threadId)));
    },
    /**
     * The store wrote the manager's facts: when its chat now owes a pointer to a question asked on
     * one of its issues, the pointer goes out as soon as it is due, unwaited for. why on every write,
     * not on each way of asking: the store marks the question as it is asked, whoever asks it (the
     * manager, or the plugin at an issue's cap), so no way of asking has a step to remember.
     */
    wrote(id: CoordinatorId): void {
      if (store.owedPointers(id).length > 0) unwaited(deliver(id));
    },
    reply,
    endedQuietly,
    tried,
    ask,
    notice,
    closeChat,
    /**
     * Runs `act` in the manager's serial path, where its chat's first message starts its work
     * thread: none starts while it runs, and one whose start began has bound before it runs.
     */
    serially: <T>(id: CoordinatorId, act: () => T | Promise<T>): Promise<T> => inTurn(id, act),
    /**
     * The tick: a chat its manager no longer has, deleted, closed or replaced by a new one, is
     * forgotten, with all the relay holds of it, its session included. Then each chat with anything
     * open, waiting or standing, or a signal it couldn't settle, settles from bb's state, each on its
     * own: one that can't be read leaves the rest settled. Then each manager's waiting news goes out
     * if it is due.
     */
    async tick(): Promise<void> {
      // why outside the serial path: a message to a chat its manager no longer has is answered as closed before the relay holds anything of it (message).
      for (const threadId of new Set([...chats.keys(), ...unsettled, ...closedFailed, ...sessions])) if (!isManagersChat(threadId)) forget(threadId);
      // why only these: a chat whose turn closed failed, with nothing open or waiting, has nothing to settle.
      for (const threadId of new Set([...chats.keys(), ...unsettled])) {
        const role = store.roleOfThread(threadId);
        if (role?.kind !== "chat") continue;
        await inTurn(role.coordinatorId, async () => {
          const chat = store.chat(role.coordinatorId);
          if (chat?.threadId === threadId && (chats.has(threadId) || unsettled.has(threadId))) await settle(chat, null);
        }).catch((error: unknown) => bb.log.warn(`Could not settle the chat ${threadId}; the next tick tries again: ${messageOf(error)}`));
      }
      // why every tick: a read event missed, or a restart, must only delay waiting news.
      for (const id of store.managersWithNewsWaiting()) await deliver(id).catch((error: unknown) => bb.log.warn(`Could not send the waiting news of ${id}; the next tick tries again: ${messageOf(error)}`));
    },
  };
}

/**
 * How bb took the message: recorded at once, or into the work thread's queue as `row`. A send bb
 * recorded nothing for leaves nothing to answer, so it is refused as not passed on.
 */
function deliveryOf(sent: Sent, row: Extract<Row, { kind: "message" }>): Delivery {
  if (sent.delivery === "queued") return { kind: "queued", id: queuedMessageIdSchema.parse(sent.queuedMessage.id), row };
  if (sent.messageSequence === null) throw new Error("bb recorded no message for it.");
  return { kind: "sent", after: sent.messageSequence - 1 };
}

/** bb's refusal of an answer past its size cap (THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT, bb 0.52). */
const tooLargeSchema = z.object({ status: z.literal(413) });

/** bb's answer to a retry of a failed turn that no longer stands: the thread moved on, or never failed (requireFailedTurn, bb 0.52). */
const noFailedTurnSchema = z.object({ status: z.literal(409), code: z.literal("no_failed_turn") });

/** Whether every part of the input is the plugin's own text, which bb shows nobody: a chat's spawn message (chats.ts). */
const isPluginOnly = (input: Input): boolean => input.every((part) => part.type === "text" && part.visibility === "agent-only");

const newKey = () => ({ providerItemId: `note-${randomUUID()}` });

/** An answer of what the manager wrote, under an id the plugin mints: bb gives a tool call none of its own. */
const noteOf = (chat: Chat, written: Written): Note => ({ id: newNoteId(), coordinatorId: chat.coordinatorId, ...written, urgency: "answer" });

/** News of what the manager wrote at `at`, under an id the plugin mints: plain news about nothing (note.ts). */
const newsOf = (chat: Chat, written: Written, at: number): ManagersNews => ({ id: newNoteId(), coordinatorId: chat.coordinatorId, ...written, urgency: "news", at, about: null, asks: null });

/** News the manager wrote, not the plugin's pointer to a question. */
type ManagersNews = Extract<News, { asks: null }>;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A whole message, as one item opened and closed. */
const said = (key: { providerItemId: string }, text: string): Delta[] => [
  { kind: "item.open", key, item: { type: "agentMessage", text: "" } },
  { kind: "item.close", key, status: "completed", item: { type: "agentMessage", text } },
];

/** A note as one chat message, keyed by its id: its summary, and the Details row's directive when it has more (note.ts messageMarkdown). */
const saidNote = (note: Note): Delta[] => said({ providerItemId: note.id }, messageMarkdown(note.id, note));

const boundary = (close: Close): Delta =>
  close.kind === "failed" ? { kind: "turn.boundary", status: "failed", error: { message: close.message } } : { kind: "turn.boundary", status: close.kind };
