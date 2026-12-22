import type { BbPluginApi, PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../error-text.ts";
import type { Agent, AgentId, EndedHow } from "../../model/agent/agent.ts";
import type { DecisionId, Outcome } from "../../model/decision.ts";
import type { CommentId } from "../../model/feed/comment-id.ts";
import type { GivenHandoff, Handoff, HandoffId, NewHandoff } from "../../model/agent/handoff.ts";
import type { Copied } from "../../model/attachment.ts";
import { wakes, type InboxEvent, type StoredEvent } from "../../model/inbox/inbox-event.ts";
import type { CaughtUp } from "../../model/compaction/caught-up.ts";
import { compactionDue } from "../../model/compaction/compact-at.ts";
import { compactedDoorbellText, doorbellText } from "../../model/inbox/wake-text.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { IssueView } from "../../model/issue/status.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { CheckId } from "../../model/verdict/check.ts";
import type { CheckoutRead } from "../../model/verdict/checkout.ts";
import type { PrSnapshot, PrUnavailable } from "../../model/verdict/pr.ts";
import { isLive, latestTurnSeq, threadsById, type TurnsBb } from "../agents/threads.ts";
import type { CompactionReading } from "../manager/compaction-watch.ts";
import type { MemoryRoot } from "../memory/memory-files.ts";
import { storeReport } from "../memory/report-file.ts";
import { refusedCompaction } from "../verify/send-refusal.ts";
import type { GivenUp, Settlement, VerdictFrom } from "../store/issue/checks-store.ts";
import type { NewComment } from "../store/feed/comments-store.ts";
import type { Store } from "../store/store.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type SendArgs = Parameters<Threads["send"]>[0];
type Delivery = { delivery: "sent" } | { delivery: "queued"; queuedMessage: { id: string } };

type ListedThread = { id: string; archivedAt: number | null; deletedAt: number | null };

type QueuedMessage = Pick<Awaited<ReturnType<Threads["queuedMessages"]["list"]>>[number], "id" | "state" | "failureReason">;

type InboxBb = TurnsBb & {
  log: Pick<PluginLogger, "warn">;
  onDispose(hook: () => void): void;
  events: { on(event: "message.dispatched" | "message.cancelled", handler: (payload: { entry: { id: string } }) => void): void };
  sdk: {
    threads: {
      send(args: SendArgs): Promise<Delivery>;
      get(args: { threadId: string }): Promise<{ status: Awaited<ReturnType<Threads["get"]>>["status"] }>;
      context(args: { threadId: string }): Promise<{ usage: { usedTokens: number; modelContextWindow: number } | null }>;
      list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<ListedThread[]>;
      queuedMessages: {
        list(args: { threadId: string }): Promise<QueuedMessage[]>;
        delete(args: { threadId: string; queuedMessageId: string }): Promise<unknown>;
      };
    };
  };
};

type InboxStore = Pick<
  Store,
  | "coordinator"
  | "commentIssue"
  | "issues"
  | "check"
  | "insertHandoff"
  | "record"
  | "giveUpCheck"
  | "settleReturned"
  | "endAgent"
  | "standThrough"
  | "voidHandoff"
  | "setVerify"
  | "compactAt"
  | "afterCompaction"
  | "compacted"
  | "insertEvent"
  | "unannounced"
  | "coordinatorsToRing"
  | "announce"
  | "unread"
  | "markCaughtUp"
  | "announcesUnread"
  | "doorbell"
  | "doorbells"
  | "clearDoorbell"
  | "reopenDoorbell"
  | "savePrRead"
  | "markPrUnavailable"
  | "dueReminders"
  | "fireReminder"
  | "decision"
  | "settleDecision"
  | "recordOwnTree"
  | "recordUnblocked"
>;

type Doorbell = ReturnType<Store["doorbells"]>[number];

type Deps = {
  bb: InboxBb;
  store: InboxStore;
  memory: Pick<MemoryRoot, "of">;
  reading: Pick<CompactionReading, "refresh">;
  onChange(id: CoordinatorId): void;
};

export type Inbox = ReturnType<typeof createInbox>;

export function createInbox({ bb, store, memory, reading, onChange }: Deps) {
  const ringing = new Set<CoordinatorId>();
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
  });

  async function ring(id: CoordinatorId): Promise<void> {
    if (disposed || ringing.has(id) || store.doorbell(id) !== null) return;
    const coordinator = store.coordinator(id);
    const events = store.unannounced(id);
    if (coordinator === null || !events.some(({ event }) => wakes(event))) return;
    ringing.add(id);
    let delivery: "sent" | "queued";
    try {
      const text = doorbellText(events, {
        titles: new Map(store.issues(id).map(({ id, title }) => [id, title])),
        check: store.check,
        decision: store.decision,
      });
      const sent = await sendDoorbell(id, coordinator.workThreadId, text);
      store.announce(id, events.map((event) => event.id), sent.delivery === "queued" ? sent.queuedMessage.id : null, Date.now());
      delivery = sent.delivery;
    } catch (error) {
      bb.log.warn(`Could not wake the regional manager ${coordinator.workThreadId}; the next tick tries again: ${messageOf(error)}`);
      return;
    } finally {
      ringing.delete(id);
    }
    if (delivery === "sent") await ring(id);
  }

  async function sendDoorbell(id: CoordinatorId, threadId: string, text: string): Promise<Delivery> {
    const afterTurnSeq = await dueCompaction(id, threadId).catch((error: unknown) => {
      bb.log.warn(`Could not read the context of ${threadId} (${id}), so its wake doesn't compact it: ${messageOf(error)}`);
      return null;
    });
    if (afterTurnSeq === null) return send(threadId, text, false);
    try {
      const sent = await send(threadId, compactedDoorbellText(text), true);
      store.compacted(id, afterTurnSeq);
      return sent;
    } catch (error) {
      if (!refusedCompaction(error)) throw error;
      bb.log.warn(`bb didn't compact ${threadId} (${id}) before its wake, so it wakes as it is: ${messageOf(error)}`);
      return send(threadId, text, false);
    }
  }

  async function dueCompaction(id: CoordinatorId, threadId: string): Promise<number | null> {
    const { usage } = await bb.sdk.threads.context({ threadId });
    if (usage === null) return null;
    await reading.refresh(id, threadId);
    if (!compactionDue(usage, store.compactAt(id), store.afterCompaction(id))) return null;
    const { status } = await bb.sdk.threads.get({ threadId });
    if (status !== "idle" && status !== "error") return null;
    return (await latestTurnSeq(bb, threadId)) ?? 0;
  }

  const send = (threadId: string, text: string, compactFirst: boolean): Promise<Delivery> =>
    bb.sdk.threads.send({ threadId, input: [{ type: "text", text, visibility: "agent-only", mentions: [] }], mode: "queue-if-active", ...(compactFirst ? { compactFirst: true } : {}) });

  function ringSoon(id: CoordinatorId): void {
    ring(id).catch((error: unknown) => bb.log.warn(`Could not ring ${id}: ${messageOf(error)}`));
  }

  async function withdraw(id: CoordinatorId): Promise<void> {
    const queuedMessageId = store.doorbell(id);
    const coordinator = store.coordinator(id);
    if (disposed || queuedMessageId === null || coordinator === null || store.announcesUnread(id, queuedMessageId)) return;
    try {
      await bb.sdk.threads.queuedMessages.delete({ threadId: coordinator.workThreadId, queuedMessageId });
    } catch (error) {
      bb.log.warn(`Could not take back the queued doorbell ${queuedMessageId}; it may have been sent already: ${messageOf(error)}`);
      return;
    }
    if (store.clearDoorbell(queuedMessageId) !== null) await ring(id);
  }

  async function check(doorbell: Doorbell): Promise<void> {
    const queue = await queueOf(doorbell);
    if (queue === null) return;
    const queued = queue.find((message) => message.id === doorbell.queuedMessageId);
    if (queued === undefined) store.clearDoorbell(doorbell.queuedMessageId);
    else if (queued.state === "failed_exhausted") await giveUp(doorbell, queued.failureReason);
  }

  async function queueOf({ coordinatorId, workThreadId }: Doorbell): Promise<QueuedMessage[] | null> {
    try {
      return await bb.sdk.threads.queuedMessages.list({ threadId: workThreadId });
    } catch (error) {
      bb.log.warn(`Could not read the queue of ${workThreadId} (${coordinatorId}); its doorbell stays: ${messageOf(error)}`);
      return null;
    }
  }

  async function giveUp({ coordinatorId, workThreadId, queuedMessageId }: Doorbell, failureReason: string | null): Promise<void> {
    bb.log.warn(`bb gave up sending the doorbell ${queuedMessageId} to ${workThreadId} (${coordinatorId}), so it rings again: ${failureReason ?? "no reason given"}`);
    store.reopenDoorbell(queuedMessageId);
    try {
      await bb.sdk.threads.queuedMessages.delete({ threadId: workThreadId, queuedMessageId });
    } catch (error) {
      bb.log.warn(`Could not take the failed doorbell ${queuedMessageId} out of the queue of ${workThreadId}; it stays there, failed: ${messageOf(error)}`);
    }
  }

  async function fireDueReminders(now: number): Promise<void> {
    const due = store.dueReminders(now);
    if (due.length === 0) return;
    const threads = await threadsById(bb, [...new Set(due.map((reminder) => reminder.workThreadId))]);
    if (disposed) return;
    for (const { id, workThreadId } of due) {
      const thread = threads.get(workThreadId);
      if (thread !== undefined && isLive(thread)) store.fireReminder(id, now);
    }
  }

  function stored<T>(given: GivenHandoff, insert: (handoff: Copied<NewHandoff>) => T): T {
    if (given.status !== "done") return insert(given);
    const { delivery } = given;
    if (delivery.kind === "commit") return insert({ ...given, delivery });
    const earlier = store.record(given.coordinatorId, given.issueId).map(({ handoff }) => handoff);
    return storeReport(memory.of(given.coordinatorId), given.issueId, earlier, delivery.report, (file) => insert({ ...given, delivery: { ...delivery, file } }));
  }

  function recorded(id: CoordinatorId): void {
    onChange(id);
    ringSoon(id);
  }

  const settle = ({ entry }: { entry: { id: string } }) => {
    const id = store.clearDoorbell(entry.id);
    if (id !== null) ringSoon(id);
  };
  bb.events.on("message.dispatched", settle);
  bb.events.on("message.cancelled", settle);

  return {
    handoff(given: GivenHandoff, checkout: CheckoutRead, branch: string | null): ReturnType<Store["insertHandoff"]> {
      const inserted = stored(given, (handoff) => store.insertHandoff(handoff, checkout, branch));
      recorded(given.coordinatorId);
      return inserted;
    },

    giveUpCheck(checkId: CheckId, from: VerdictFrom, why: GivenUp, at: number): boolean {
      const id = store.giveUpCheck(checkId, from, why, at);
      if (id !== null) recorded(id);
      return id !== null;
    },

    settleCheck(checkId: CheckId, as: Settlement, merged: number | null): void {
      const id = store.settleReturned(checkId, as, Date.now(), merged);
      if (id !== null) recorded(id);
    },

    standThrough(handoff: Pick<Handoff, "id" | "coordinatorId">, turnSeq: number, answered: Extract<InboxEvent, { kind: "answered" }> | null): boolean {
      const moved = store.standThrough(handoff.id, turnSeq, answered, Date.now());
      if (moved && answered !== null) recorded(handoff.coordinatorId);
      return moved;
    },

    voidHandoff(handoff: Pick<Handoff, "id" | "coordinatorId">, told: Extract<InboxEvent, { kind: "idle-without-handoff" }> | null, unlessAccepted: CheckId | null): "voided" | "accepted" | "ended" {
      const outcome = store.voidHandoff(handoff.id, told, unlessAccepted, Date.now());
      if (outcome === "voided") recorded(handoff.coordinatorId);
      return outcome;
    },

    endAgent(agent: Pick<Agent, "coordinatorId" | "id" | "issueId">, how: EndedHow, left: HandoffId | null, placed: boolean): void {
      if (store.endAgent(agent, how, left, placed, Date.now())) recorded(agent.coordinatorId);
    },

    prRead(coordinatorId: CoordinatorId, branch: string, on: { issueId: IssueId; agentId: AgentId }, pr: PrSnapshot | null, handoffAtRead: HandoffId | null, at: number): void {
      store.savePrRead(coordinatorId, branch, on, pr, handoffAtRead, at);
      onChange(coordinatorId);
    },

    prUnavailable(coordinatorId: CoordinatorId, branch: string, unavailable: PrUnavailable, at: number): void {
      store.markPrUnavailable(coordinatorId, branch, unavailable, at);
      onChange(coordinatorId);
    },

    setVerify(id: CoordinatorId, verify: boolean): void {
      if (store.setVerify(id, verify, Date.now())) recorded(id);
    },

    settleDecision(id: CoordinatorId, decisionId: DecisionId, outcome: Outcome): ReturnType<Store["settleDecision"]> {
      const settled = store.settleDecision(id, decisionId, outcome);
      if (settled === "settled") recorded(id);
      return settled;
    },

    commentIssue(id: CoordinatorId, comment: NewComment): CommentId | null {
      const commentId = store.commentIssue(id, comment, Date.now());
      if (commentId !== null) recorded(id);
      return commentId;
    },

    ownTreeRead(id: CoordinatorId, fileCount: number): void {
      if (store.recordOwnTree(id, fileCount, Date.now())) recorded(id);
    },

    unblocked(id: CoordinatorId, views: readonly IssueView[]): void {
      if (store.recordUnblocked(id, views, Date.now())) recorded(id);
    },

    record(id: CoordinatorId, event: InboxEvent): void {
      store.insertEvent(id, event, Date.now());
      recorded(id);
    },

    recorded,

    unread: (id: CoordinatorId): StoredEvent[] => store.unread(id),

    caughtUp(id: CoordinatorId, events: readonly StoredEvent[], caughtUp: CaughtUp | null): void {
      store.markCaughtUp(id, events.map((event) => event.id), Date.now(), caughtUp);
      withdraw(id).catch((error: unknown) => bb.log.warn(`Could not take back the doorbell of ${id}: ${messageOf(error)}`));
    },

    async tick(now: number): Promise<void> {
      await fireDueReminders(now).catch((error: unknown) => bb.log.warn(`Could not check the reminders; the next tick tries again: ${messageOf(error)}`));
      for (const doorbell of store.doorbells()) {
        if (disposed) return;
        await check(doorbell);
      }
      await Promise.all(store.coordinatorsToRing().map(ring));
    },
  };
}
