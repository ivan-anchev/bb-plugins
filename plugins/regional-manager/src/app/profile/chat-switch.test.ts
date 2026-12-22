import "../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { coordinatorContract as contract, type ListedCoordinator as Coordinator, type NotStarted } from "../../contract.ts";
import { coordinatorIdSchema } from "../../model/role.ts";
import { PROJECT, PROVIDERS, sidebarThread } from "../test-sidebar.ts";

// A started manager's profile editor holds its Chat switch: on while the thread the user opens it in
// is its chat, off while it has one thread. It shows the plugin's current read, opens the thread the
// manager is talked to in once a change saves, says why a change was refused and reads the manager
// again, and is disabled, saying why, for a manager on a provider with no desk.

const { ChatSwitch } = await import("./chat-switch.tsx");

afterEach(cleanup);

const ID = coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");
const LOOK = { kind: "blob", shape: "bear", hue: "green", expression: "neutral" } as const;
const manager = (threadId: string, workThreadId: string | null = threadId): Coordinator => ({ id: ID, threadId, workThreadId, projectId: PROJECT.id, description: null, avatar: LOOK });

type Setup = {
  /** What each read of the managers answers, in turn; the last one from then on. */
  reads: ({ coordinators: Coordinator[]; notStarted: NotStarted[] })[];
  /** What setChat does: answers with the thread to open, or throws bb's refusal. */
  setChat?: (input: { on: boolean }) => { threadId: string };
  /** The provider the manager's thread runs on, as bb's sidebar lists it. */
  providerId?: string;
};

/** The switch over a plugin whose managers' read answers each of `reads` in turn, as bb's sidebar lists the manager's thread `thr_1`. */
function mount({ reads, setChat = () => ({ threadId: "thr_chat" }), providerId = "claude-code" }: Setup) {
  let read = 0;
  const rpc = {
    coordinators: () => reads[Math.min(read++, reads.length - 1)] ?? { coordinators: [], notStarted: [] },
    setChat: (input: unknown) => setChat(contract.setChat.input.parse(input)),
  };
  const threads = [{ ...sidebarThread("thr_1", "Webhooks"), providerId }, { ...sidebarThread("thr_chat", "Webhooks"), providerId: "rm-chat-claude-code" }];
  const view = renderSlot({ component: ChatSwitch }, { coordinatorId: ID }, { experimental_rpcContract: contract, rpc, sidebarThreads: { status: "ready", threads, projects: [PROJECT] }, providers: { status: "ready", providers: PROVIDERS } });
  const toggle = () => view.findByRole("switch", { name: "Chat" });
  const readCount = () => view.rpcCalls.filter(({ method }) => method === "coordinators").length;
  return { view, toggle, reads: readCount };
}

const oneThread = { coordinators: [manager("thr_1")], notStarted: [] };
const inChat = { coordinators: [manager("thr_chat", "thr_1")], notStarted: [] };

test("a manager with one thread shows the switch off, saying what on would do", async () => {
  const { toggle } = mount({ reads: [oneThread] });

  const shown = await toggle();

  assert.equal(shown.getAttribute("aria-checked"), "false");
  assert.equal(shown.getAttribute("aria-disabled"), "false");
  assert.match(shown.ownerDocument.getElementById(shown.getAttribute("aria-describedby") ?? "")?.textContent ?? "", /^Talk to it in a chat of its own\. This thread, with its history, stays behind the chat as its work thread\.$/);
});

test("a manager whose thread is its chat shows the switch on", async () => {
  const { toggle } = mount({ reads: [inChat] });

  assert.equal((await toggle()).getAttribute("aria-checked"), "true");
});

test("a manager started in a chat whose work thread hasn't started shows the switch on and disabled, saying why, and a press asks for nothing", async () => {
  const { view, toggle } = mount({ reads: [{ coordinators: [manager("thr_chat", null)], notStarted: [] }] });

  const shown = await toggle();
  fireEvent.click(shown);

  assert.deepEqual([shown.getAttribute("aria-checked"), shown.getAttribute("aria-disabled")], ["true", "true"]);
  assert.match(shown.ownerDocument.getElementById(shown.getAttribute("aria-describedby") ?? "")?.textContent ?? "", /its chat stays on until your first message there reaches it\.$/);
  assert.equal(view.rpcCalls.filter(({ method }) => method === "setChat").length, 0);
});

test("a manager not started yet shows no switch", async () => {
  const { view, reads } = mount({ reads: [{ coordinators: [], notStarted: [{ id: ID, name: "Webhooks", description: null, avatar: LOOK }] }] });

  await waitFor(() => assert.equal(reads(), 1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(view.queryByRole("switch"), null);
});

test("turning it on asks for the chat, then opens it", async () => {
  const asked: boolean[] = [];
  const { view, toggle } = mount({ reads: [oneThread, inChat], setChat: ({ on }) => (asked.push(on), { threadId: "thr_chat" }) });

  await act(async () => fireEvent.click(await toggle()));

  assert.deepEqual(asked, [true]);
  await waitFor(() => assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_chat" }]));
});

test("turning it off asks for one thread again, then opens the manager's own thread", async () => {
  const asked: boolean[] = [];
  const { view, toggle } = mount({ reads: [inChat, oneThread], setChat: ({ on }) => (asked.push(on), { threadId: "thr_1" }) });

  await act(async () => fireEvent.click(await toggle()));

  assert.deepEqual(asked, [false]);
  await waitFor(() => assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_1" }]));
});

test("a refused change says why beside the switch, opens nothing, and the switch shows what the manager's read says after it", async () => {
  const { view, toggle, reads } = mount({
    reads: [oneThread, inChat],
    setChat: () => {
      throw new Error("The manager's thread has no turn on record yet. Try again once its first turn has started.");
    },
  });
  assert.equal((await toggle()).getAttribute("aria-checked"), "false");

  await act(async () => fireEvent.click(await toggle()));

  assert.equal((await view.findByRole("alert")).textContent, "Could not turn the chat on: The manager's thread has no turn on record yet. Try again once its first turn has started.");
  await waitFor(() => assert.equal(reads(), 2, "the manager is read again"));
  await waitFor(async () => assert.equal((await toggle()).getAttribute("aria-checked"), "true", "and the switch follows that read, not what it showed before"));
  assert.deepEqual(view.navigateCalls, []);
});

test("a manager on a provider with no desk shows the switch disabled, saying why, and a press asks for nothing", async () => {
  const asked: boolean[] = [];
  const { view, toggle } = mount({ reads: [oneThread], providerId: "pi", setChat: ({ on }) => (asked.push(on), { threadId: "thr_chat" }) });
  const shown = await toggle();

  await act(async () => fireEvent.click(shown));

  assert.equal(shown.getAttribute("aria-disabled"), "true");
  assert.equal(shown.ownerDocument.getElementById(shown.getAttribute("aria-describedby") ?? "")?.textContent, "A manager on Pi can't have a chat yet: chats run in front of Claude Code and Codex managers.");
  assert.deepEqual(asked, []);
  assert.deepEqual(view.navigateCalls, []);
});
