import assert from "node:assert/strict";
import { test } from "node:test";
import { levels } from "../testing/fake-bb/catalog.ts";
import { harness } from "../testing/harness.ts";
import { bbHttpError, newThreadRequest, settled } from "../testing/helpers.ts";
import { asShown } from "../testing/fake-bb/desk.ts";

/**
 * Each provider's catalog in bb for these tests: Claude Code with a model that lists only Low (as
 * Haiku 4.5 does) and an alias bb shows only once selected; Codex with a second model, each of whose
 * own default is low, as bb lists Codex models.
 */
const CATALOG = [
  {
    id: "claude-code",
    available: true,
    models: [
      { model: "opus", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: levels("low", "medium", "high", "max") },
      { model: "sonnet", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: levels("low", "medium", "high") },
      { model: "haiku-old", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low") },
      { model: "edge", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "max") },
    ],
    selectedOnly: [{ model: "sonnet-alias", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: levels("low", "medium", "high") }],
  },
  {
    id: "codex",
    available: true,
    models: [
      { model: "gpt-default", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "medium", "high", "xhigh") },
      { model: "gpt-mini", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "medium") },
    ],
  },
];

const PROVIDERS = [
  { providerId: "claude-code", model: "opus", reasoningLevel: "max", deskId: "rm-chat-claude-code", pick: { model: "sonnet", reasoningLevel: "medium" } },
  { providerId: "codex", model: "gpt-default", reasoningLevel: "xhigh", deskId: "rm-chat-codex", pick: { model: "gpt-mini", reasoningLevel: "medium" } },
] as const;

/** A manager started on `providerId`'s `model` at `reasoningLevel`, with its chat on and idle. */
async function chatting({ providerId, model, reasoningLevel }: (typeof PROVIDERS)[number]) {
  const kit = harness();
  kit.providers.list = structuredClone(CATALOG);
  const { coordinatorId, threadId: workThreadId } = await kit.startManager("Webhooks", { verify: false, request: { ...newThreadRequest("Webhooks"), providerId, model, reasoningLevel } });
  const chatThreadId = await kit.chatOn(coordinatorId);
  /** The user sends `text` in the chat, and whatever the relay does with it has run. */
  const send = async (text: string) => {
    await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }]);
    await settled();
  };
  /** The work thread's turn ends, and the relay has run on it. */
  const workEnds = async () => {
    await kit.idle(workThreadId, "ok");
    await settled();
  };
  /** The model and level of the work thread's latest turn, as its provider's session records it. */
  const lastRanOn = () => kit.thread(workThreadId).ranOn.at(-1);
  return { kit, coordinatorId, workThreadId, chatThreadId, send, workEnds, lastRanOn };
}

const described = (...levels: string[]) => levels.map((level) => ({ reasoningEffort: level, description: `${level} reasoning` }));

test("each desk's picker lists only its own provider's models, its selected-only ones apart, each with its own levels from Medium up and their names; a model's default level is high where it lists high, else one it keeps (Max, not Low); a model with nothing above Low is left out", async () => {
  const kit = harness();
  kit.providers.list = structuredClone(CATALOG);

  assert.deepEqual(await kit.desks.models("rm-chat-claude-code"), {
    models: [
      { id: "opus", displayName: "opus (display)", description: "The opus model", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: described("medium", "high", "max") },
      { id: "sonnet", displayName: "sonnet (display)", description: "The sonnet model", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: described("medium", "high") },
      { id: "edge", displayName: "edge (display)", description: "The edge model", isDefault: false, defaultReasoningEffort: "max", supportedReasoningEfforts: described("max") },
    ],
    selectedOnlyModels: [{ id: "sonnet-alias", displayName: "sonnet-alias (display)", description: "The sonnet-alias model", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: described("medium", "high") }],
  });
  const codex = await kit.desks.models("rm-chat-codex");
  assert.deepEqual(
    codex.models.map(({ id, defaultReasoningEffort, supportedReasoningEfforts }) => [id, defaultReasoningEffort, supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort)]),
    [
      ["gpt-default", "high", ["medium", "high", "xhigh"]],
      ["gpt-mini", "medium", ["medium"]],
    ],
    "no Claude Code model, and no Low",
  );
});

test("a desk whose provider's models bb can't load lists none, refused with bb's reason, though bb lists the provider's fallbacks", async () => {
  const kit = harness();
  kit.providers.list = [{ ...structuredClone(CATALOG[0]), models: null, fallback: [CATALOG[0].models[0]] }, { ...structuredClone(CATALOG[1]), models: null }];

  await assert.rejects(kit.desks.models("rm-chat-claude-code"), { message: "bb can't load claude-code's models there (timeout: Timed out loading models)." }, "bb lists only opus, its fallback, which the work thread may not run");
  await assert.rejects(kit.desks.models("rm-chat-codex"), { message: "bb can't load codex's models there (auth_required)." });
});

test("a manager started on a model bb shows only once selected, an alias, gets a chat whose picker lists it and opens on it", async () => {
  const kit = harness();
  kit.providers.list = structuredClone(CATALOG);
  const { coordinatorId } = await kit.startManager("Webhooks", { verify: false, request: { ...newThreadRequest("Webhooks"), providerId: "claude-code", model: "sonnet-alias", reasoningLevel: "high" } });
  const chatThreadId = await kit.chatOn(coordinatorId);

  assert.deepEqual(kit.desks.picked(chatThreadId), { model: "sonnet-alias", reasoningLevel: "high" });
  assert.deepEqual((await kit.desks.models("rm-chat-claude-code")).selectedOnlyModels?.map(({ id }) => id), ["sonnet-alias"]);
  await kit.desks.pick(chatThreadId, { model: "sonnet-alias", reasoningLevel: "high" });
});

for (const manager of PROVIDERS) {
  test(`a ${manager.providerId} manager's new chat opens its picker on the work thread's model and level`, async () => {
    const { kit, chatThreadId } = await chatting(manager);

    assert.deepEqual(kit.desks.picked(chatThreadId), { model: manager.model, reasoningLevel: manager.reasoningLevel });
  });

  test(`a ${manager.providerId} manager's work thread moves to the chat's pick before the message reaches it: that work turn and the next wake run on the pick`, async () => {
    const { kit, workThreadId, chatThreadId, send, workEnds, lastRanOn } = await chatting(manager);
    await send("Status?");
    assert.deepEqual(lastRanOn(), { model: manager.model, reasoningLevel: manager.reasoningLevel }, "untouched, the picker keeps the work thread where it was");
    await workEnds();

    await kit.desks.pick(chatThreadId, manager.pick);
    await send("And now?");
    assert.deepEqual(lastRanOn(), manager.pick, "the turn that reads the message");
    await workEnds();
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    assert.deepEqual(lastRanOn(), manager.pick, "the wake after it");
    assert.deepEqual(kit.desks.problems(), []);
  });
}

test("a pick the work thread can't run where it runs fails the chat's turn with bb's reason, and the work thread gets no message", async () => {
  const { kit, workThreadId, chatThreadId, send } = await chatting(PROVIDERS[0]);
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model === "opus") }]);
  const sent = kit.sent().length;

  await kit.desks.pick(chatThreadId, { model: "sonnet", reasoningLevel: "high" });
  await send("Status?");

  const why = `I couldn't pass that on to my work thread: HTTP 400: Model "sonnet" is not available in this thread's claude-code model catalog. Choose a model offered by claude-code; changing providers requires starting a new thread.`;
  const [, turn] = kit.desks.turns(chatThreadId);
  assert.deepEqual([turn?.messages.map(({ text }) => asShown(text)), turn?.end], [[why], { status: "failed", error: why }], "said, as bb's failure row shows no reason");
  assert.equal(kit.sent().length, sent, "nothing sent");
  assert.equal(kit.thread(workThreadId).execution?.model, "opus");
});

test("a move bb fails, then a send bb fails, each leave the message unsent and said in the chat; sending it again moves the work thread and sends it", async () => {
  const { kit, workThreadId, chatThreadId, send, lastRanOn } = await chatting(PROVIDERS[0]);
  const sent = kit.sent().length;
  await kit.desks.pick(chatThreadId, { model: "sonnet", reasoningLevel: "medium" });

  kit.threadUpdates.failNext.push(bbHttpError(503, "model_catalog_unavailable", "Unable to load claude-code models to validate the change. Try again once the host is connected."));
  await send("Status?");
  assert.equal(kit.sent().length, sent, "a failed move sends nothing");
  assert.equal(kit.thread(workThreadId).execution?.model, "opus");

  kit.sends.failure = { threadId: workThreadId, error: bbHttpError(409, "thread_not_writable", "Thread is busy"), taken: false };
  await send("Status?");
  assert.equal(kit.thread(workThreadId).execution?.model, "sonnet", "moved, though the send failed");
  kit.sends.failure = null;

  await send("Status?");
  assert.deepEqual(lastRanOn(), { model: "sonnet", reasoningLevel: "medium" });
  assert.deepEqual(
    kit.desks.turns(chatThreadId).slice(1).map(({ end }) => end?.status ?? "working"),
    ["failed", "failed", "working"],
  );
  assert.equal(kit.sent().length, sent + 1);
});

test("a message on a model alone moves a work thread at Max to that model's level nearest Max, High, as bb reconciles a level the model doesn't list", async () => {
  const { kit, workThreadId, chatThreadId, workEnds, lastRanOn } = await chatting(PROVIDERS[0]);
  assert.equal(kit.thread(workThreadId).execution?.reasoningLevel, "max");

  await kit.desks.tell(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }], { model: "sonnet" });
  await settled();
  await workEnds();

  assert.deepEqual(lastRanOn(), { model: "sonnet", reasoningLevel: "high" }, "sonnet lists Low, Medium and High");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a message on Low, as bb thread tell --model can send it, is refused with why and sends nothing: no manager runs below Medium", async () => {
  const { kit, workThreadId, chatThreadId } = await chatting(PROVIDERS[1]);
  const sent = kit.sent().length;

  await kit.desks.tell(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }], { model: "gpt-default", reasoningLevel: "low" });
  await settled();

  const why = "I couldn't pass that on to my work thread: a manager doesn't run on low reasoning. Pick Medium or higher in the chat's picker.";
  const [, turn] = kit.desks.turns(chatThreadId);
  assert.deepEqual([turn?.messages.map(({ text }) => asShown(text)), turn?.end], [[why], { status: "failed", error: why }]);
  assert.equal(kit.sent().length, sent);
  assert.equal(kit.thread(workThreadId).execution?.reasoningLevel, "xhigh");
});

test("a message bb refuses while the chat's turn is open is said at once, and the turn ends failed with its reason once the earlier message is answered", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds } = await chatting(PROVIDERS[0]);
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model === "opus") }]);
  await send("Status?");
  const sent = kit.sent().length;

  await kit.desks.tell(chatThreadId, [{ type: "text", text: "And BBP-3?", mentions: [] }], { model: "sonnet", reasoningLevel: "high" });
  await settled();
  assert.equal(kit.sent().length, sent, "the second message isn't sent");
  await workEnds();

  const why = `I couldn't pass that on to my work thread: HTTP 400: Model "sonnet" is not available in this thread's claude-code model catalog. Choose a model offered by claude-code; changing providers requires starting a new thread.`;
  const [, turn] = kit.desks.turns(chatThreadId);
  assert.deepEqual(
    [turn?.user, turn?.messages.map(({ text }) => asShown(text)), turn?.end],
    [["Status?", "And BBP-3?"], [why, "ok"], { status: "failed", error: why }],
  );
  assert.deepEqual(kit.desks.problems(), []);
});

/**
 * The verifier's sequence on a Claude Code manager whose work thread can't run sonnet: a first
 * message; a steer on sonnet, which bb refuses; a corrected steer on opus; both answered, so the
 * chat's turn ends failed on the refused one. `deliveries`: what has reached the work thread since,
 * each message bb took for it and each request it retried.
 */
async function refusedThenCorrected() {
  const chat = await chatting(PROVIDERS[0]);
  const { kit, workThreadId, chatThreadId, send, workEnds } = chat;
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model !== "sonnet") }]);

  await send("C6: first");
  await kit.desks.tell(chatThreadId, said("C7: refused steer"), { model: "sonnet", reasoningLevel: "high" });
  await settled();
  await kit.desks.tell(chatThreadId, said("C8: corrected steer"), { model: "opus", reasoningLevel: "high" });
  await settled();
  await workEnds();
  const [corrected] = kit.queued(workThreadId);
  assert.ok(corrected !== undefined, "C8 waits behind C6's work turn");
  await kit.dispatch(corrected);
  await settled();
  await workEnds();
  assert.equal(kit.desks.turns(chatThreadId).at(-1)?.end?.status, "failed", "the turn failed on the refused steer");
  return { ...chat, deliveries: deliveriesSince(kit, workThreadId) };
}

/** What reaches the work thread from now on: each message bb takes for it, by its text, and each request bb retries in it. */
function deliveriesSince(kit: Awaited<ReturnType<typeof chatting>>["kit"], workThreadId: string) {
  const [sent, retried] = [kit.sent().length, kit.retried().length];
  return () => ({
    sent: kit.sent().slice(sent).flatMap(({ threadId, input }) => (threadId === workThreadId ? [input.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")] : [])),
    retried: kit.retried().slice(retried),
  });
}

const said = (text: string) => [{ type: "text" as const, text, mentions: [] }];

/** The chat's last turn: what it says, and how it ended. */
const lastTurn = (kit: Awaited<ReturnType<typeof chatting>>["kit"], chatThreadId: string) => {
  const last = kit.desks.turns(chatThreadId).at(-1);
  return [last?.messages.map(({ text }) => asShown(text)), last?.end];
};
const declined = (text: string) => [[text], { status: "completed", error: null }];
const NEVER_REACHED = "Your message never reached me, so Continue sent nothing to my work thread. Send it again to pass it on.";
const UNKNOWN = "I can't tell what this Continue is for any more, so I sent nothing to my work thread. Check my work thread: if your message isn't there or queued, send it again.";

for (const reload of [false, true]) {
  test(`Continue on a turn that failed on a refused steer${reload ? ", after the plugin reloads," : ""} sends the work thread nothing, neither steer, and says the message never reached the manager; sent again, it is passed on`, async () => {
    const { kit, chatThreadId, send, deliveries } = await refusedThenCorrected();

    if (reload) kit.reload();
    await kit.desks.retry(chatThreadId);
    await settled();

    assert.deepEqual(deliveries(), { sent: [], retried: [] });
    assert.deepEqual(lastTurn(kit, chatThreadId), declined(NEVER_REACHED));
    await send("C7: refused steer");
    assert.deepEqual(deliveries(), { sent: ["C7: refused steer"], retried: [] });
    assert.deepEqual(kit.desks.problems(), []);
  });
}

test("Continue after a wake failed with the user's message queued behind it, and the plugin reloaded, sends nothing and says to look in the work thread first: following that, the message is delivered once", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds } = await chatting(PROVIDERS[0]);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await send("C6: queued behind the wake");
  assert.equal(kit.queued(workThreadId).length, 1, "C6 waits behind the wake");
  await kit.turnFailed(workThreadId, "Overloaded");
  await settled();
  assert.equal(kit.desks.turns(chatThreadId).at(-1)?.end?.status, "failed");
  const deliveries = deliveriesSince(kit, workThreadId);

  kit.reload();
  await kit.desks.retry(chatThreadId);
  await settled();
  assert.deepEqual(deliveries(), { sent: [], retried: [] });
  const line = kit.desks.turns(chatThreadId).at(-1)?.messages.at(-1)?.text ?? "";

  // The user follows the line: where it says to look first, they find C6 in the work thread's queue and don't send it again.
  const looksFirst = line.includes("if your message isn't there or queued");
  if (!looksFirst || kit.queued(workThreadId).length === 0) await send("C6: queued behind the wake");
  for (const row of kit.queued(workThreadId)) {
    await kit.dispatch(row);
    await settled();
    await workEnds();
  }
  assert.deepEqual(kit.delivered(workThreadId).filter((text) => text === "C6: queued behind the wake"), ["C6: queued behind the wake"], "once, as bb drains its queue");
  assert.equal(line, UNKNOWN);
  assert.deepEqual(kit.desks.problems(), []);
});

test("Continue whose own request bb won't read (503) sends the work thread nothing, and says why in the chat", async () => {
  const { kit, chatThreadId, deliveries } = await refusedThenCorrected();

  kit.turnEvents.failNext.push(bbHttpError(503, "service_unavailable", "bb is busy"));
  await kit.desks.retry(chatThreadId);
  await settled();

  assert.deepEqual(deliveries(), { sent: [], retried: [] });
  assert.deepEqual(lastTurn(kit, chatThreadId), declined("I couldn't tell what this Continue is for, so I sent nothing to my work thread: HTTP 503: bb is busy. Check my work thread: if your message isn't there or queued, send it again."));
  assert.deepEqual(kit.desks.problems(), []);
});

test("Continue whose retry of a failed work turn bb fails (503) records no refusal: the next Continue, once bb answers, retries that work turn, which runs", async () => {
  const { kit, coordinatorId, workThreadId, chatThreadId, send } = await chatting(PROVIDERS[0]);
  await send("C6: do the job");
  await kit.turnFailed(workThreadId, "Overloaded");
  await settled();

  // why the second read: the first reads the Continue's own request in the chat, the second the work thread as the retry begins.
  kit.turnEvents.failNext.push(null, bbHttpError(503, "service_unavailable", "bb is busy"));
  await kit.desks.retry(chatThreadId);
  await settled();
  const why = "I couldn't pass that on to my work thread: HTTP 503: bb is busy";
  assert.deepEqual(lastTurn(kit, chatThreadId), [[why], { status: "failed", error: why }]);
  assert.deepEqual([kit.retried().length, kit.store.chatRefusal(coordinatorId)], [0, null]);

  await kit.desks.retry(chatThreadId);
  await settled();

  assert.equal(kit.retried().length, 1, "the failed work turn, retried");
  assert.equal(kit.thread(workThreadId).status, "active");
  assert.deepEqual(kit.desks.problems(), []);
});

for (const replaced of [false, true]) {
  test(`a chat whose last turn failed, then ${replaced ? "replaced by a new one" : "turned off"}, is forgotten at the next tick`, async () => {
    const { kit, coordinatorId, workThreadId, chatThreadId, send } = await chatting(PROVIDERS[0]);
    // why a spy on Set: what the relay holds of a failed turn shows nowhere but its memory, which a closed chat must not keep.
    const holding = new Set<Set<unknown>>();
    const add = Set.prototype.add;
    Set.prototype.add = function (this: Set<unknown>, value: unknown) {
      // why only what keep() adds: it marks a turn closed failed; the tick's own passing sets come and go.
      if (value === chatThreadId && /\bkeep \(.*chat\/relay\/state\.ts/.test(new Error().stack ?? "")) add.call(holding, this);
      return add.call(this, value);
    };
    try {
      await kit.woken(workThreadId, "[Regional Manager] 1 update.");
      await send("Status?");
      const [row] = kit.queued(workThreadId);
      assert.ok(row !== undefined);
      kit.exhaust(row);
      await kit.tick();
      assert.equal(kit.desks.turns(chatThreadId).at(-1)?.end?.status, "failed", "bb gave up on the only row");
      assert.ok([...holding].some((held) => held.has(chatThreadId)), "the relay holds the failed turn");

      await kit.rpc.setChat({ coordinatorId, on: false });
      if (replaced) await kit.rpc.setChat({ coordinatorId, on: true });
      await kit.tick();

      assert.deepEqual([...holding].filter((held) => held.has(chatThreadId)), []);
    } finally {
      Set.prototype.add = add;
    }
  });
}

test("a chat turned off, then on again, after a refused message is forgotten: the tick never settles the closed chat for the new one, which holds no refusal", async () => {
  const { kit, coordinatorId, workThreadId, chatThreadId: closed } = await refusedThenCorrected();

  await kit.rpc.setChat({ coordinatorId, on: false });
  await kit.rpc.setChat({ coordinatorId, on: true });
  kit.threadReads.byThread.set(workThreadId, new Error("bb is unreachable"));
  await kit.tick();

  assert.deepEqual(kit.warnings().filter((warning) => warning.includes(closed)), [], "the closed chat isn't settled");
  assert.equal(kit.store.chatRefusal(coordinatorId), null, "the new chat holds no refusal");
});
