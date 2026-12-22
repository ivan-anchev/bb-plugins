import "../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { experimental_useAppPanel, experimental_useThreadRequests, useBbNavigate, useSdk, type ThreadChatMessageReference } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { createElement as h, Fragment } from "react";
import { coordinatorContract as contract, type ListedCoordinator } from "../../contract.ts";
import { coordinatorIdSchema } from "../../model/role.ts";

// Show in work thread, on the manager's messages in its chat: it opens the work thread in a split on
// the right at the turn the plugin finds for the message, or unanchored when it finds none. The
// user's own messages, and every thread that isn't a manager's chat with a work thread, offer none.

const { messageActions } = await loadPluginApp(() => import("../../../app.tsx"));
const action = messageActions.find(({ id }) => id === "show-in-work-thread") ?? assert.fail("the app registers no Show in work thread");

afterEach(cleanup);

const manager = (threadId: string, workThreadId: string | null): ListedCoordinator => ({
  id: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  threadId,
  workThreadId,
  projectId: "prj_1",
  description: null,
  avatar: { kind: "blob", shape: "bear", hue: "green", expression: "neutral" },
});

/** What the plugin answers for a message's turn. */
type Target = { workThreadId: string; messageSeq: number | null } | null;

/** A message of `threadId` as bb hands it to a message action: the manager's or the user's, recorded at `seq`. */
const message = (threadId: string, role: "assistant" | "user", seq: number): ThreadChatMessageReference => ({
  id: `msg_${seq}`,
  threadId,
  role,
  text: role === "assistant" ? "All green." : "Status?",
  sourceSeqEnd: seq,
  experimental_messageSeq: seq,
  experimental_settled: true,
  experimental_attachments: [],
  experimental_imageUrls: [],
});

/**
 * `threadId`'s timeline as bb derives each message's actions: the registration's data once for the
 * timeline, then its item per message, each shown as a button by its label; over a plugin with one
 * started manager, whose RPC answers `target` for a message's turn, or fails as it does.
 */
function timeline(threadId: string, messages: readonly ThreadChatMessageReference[], coordinator: ListedCoordinator, target: () => Target | Promise<Target> = () => null) {
  function Timeline() {
    const data = action.experimental_useData?.({ threadId });
    const context = { sdk: useSdk(), navigate: useBbNavigate(), panel: experimental_useAppPanel(), composer: null, threadRequests: experimental_useThreadRequests(), requestEdit: null, data };
    return h(
      Fragment,
      null,
      messages.map((each) => {
        const item = action.experimental_item?.({ ...context, message: each }) ?? null;
        return item === null ? null : h("button", { key: each.id, type: "button", "data-seq": each.experimental_messageSeq, onClick: () => void item.run({ invokedFrom: "button", confirm: () => {} }) }, item.label);
      }),
    );
  }
  return renderSlot({ component: Timeline }, {}, { experimental_rpcContract: contract, rpc: { coordinators: () => ({ coordinators: [coordinator], notStarted: [] }), workTurnOfMessage: target } });
}

test("in a manager's chat, its messages offer Show in work thread and the user's don't; pressing one opens the work thread in a split at the turn the plugin finds for it", async () => {
  const view = timeline("thr_chat", [message("thr_chat", "user", 40), message("thr_chat", "assistant", 44)], manager("thr_chat", "thr_work"), () => ({ workThreadId: "thr_work", messageSeq: 39 }));

  const shown = await view.findAllByRole("button", { name: "Show in work thread" });
  assert.deepEqual(
    shown.map((button) => button.dataset.seq),
    ["44"],
  );
  fireEvent.click(shown[0] ?? assert.fail("no action"));

  await waitFor(() => assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_work", options: { split: true, messageSeq: 39 } }]));
  assert.deepEqual(
    view.rpcCalls.filter(({ method }) => method === "workTurnOfMessage").map(({ input }) => input),
    [{ threadId: "thr_chat", messageSeq: 44 }],
  );
});

for (const [label, answer] of [
  ["a message whose turn the plugin can't tell, as its own lines,", () => ({ workThreadId: "thr_work", messageSeq: null })],
  ["a message whose turn the plugin fails to read", () => Promise.reject(new Error("bb is restarting"))],
] as const) {
  test(`${label} opens the work thread unanchored`, async () => {
    const view = timeline("thr_chat", [message("thr_chat", "assistant", 3)], manager("thr_chat", "thr_work"), answer);

    fireEvent.click(await view.findByRole("button", { name: "Show in work thread" }));

    await waitFor(() => assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_work", options: { split: true } }]));
  });
}

for (const [label, threadId, coordinator] of [
  ["a manager's own thread, when it has no chat", "thr_1", manager("thr_1", "thr_1")],
  ["the work thread behind a chat", "thr_work", manager("thr_chat", "thr_work")],
  ["any other thread", "thr_other", manager("thr_chat", "thr_work")],
  ["a chat whose first message hasn't started its work thread", "thr_chat", manager("thr_chat", null)],
] as const) {
  test(`${label} offers no Show in work thread`, async () => {
    const view = timeline(threadId, [message(threadId, "assistant", 7)], coordinator);
    await waitFor(() => assert.ok(view.rpcCalls.some(({ method }) => method === "coordinators")));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(view.queryByRole("button"), null);
  });
}
