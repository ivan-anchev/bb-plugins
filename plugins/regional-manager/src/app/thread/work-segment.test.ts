import "../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { coordinatorContract as contract, type Coordinator } from "../../contract.ts";
import { coordinatorIdSchema } from "../../model/role.ts";
import { PROJECT, sidebarThread } from "../test-sidebar.ts";

// A manager's chat names its work thread above the composer: Work thread opens it in a split on
// the right. Its work thread, and a manager's own thread when it has no chat, show no such button.

const { workSegment } = await import("./work-segment.tsx");

afterEach(cleanup);

const manager = (threadId: string, workThreadId: string): Coordinator => ({
  id: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  threadId,
  workThreadId,
  projectId: PROJECT.id,
  description: null,
  avatar: { kind: "blob", shape: "bear", hue: "green", expression: "neutral" },
});

/** The segment as bb mounts it in `threadId`'s context row, when its useVisible says so; over a plugin with one started manager. */
function mount(threadId: string, coordinator: Coordinator) {
  function Row() {
    const props = { threadId, projectId: PROJECT.id, environment: null, segments: [], isExpanded: false, onToggle: () => {}, toggleRef: () => {}, collapseRef: () => {} };
    return workSegment.useVisible({ threadId }) ? createElement(workSegment.summary, props) : null;
  }
  return renderSlot({ component: Row }, {}, { experimental_rpcContract: contract, rpc: { coordinators: () => ({ coordinators: [coordinator], notStarted: [] }) }, sidebarThreads: { status: "ready", threads: [sidebarThread(coordinator.threadId, "Webhooks")], projects: [PROJECT] } });
}

test("a manager's chat shows Work thread, which opens its work thread in a split on the right", async () => {
  const view = mount("thr_chat", manager("thr_chat", "thr_work"));

  fireEvent.click(await view.findByRole("button", { name: "Open the manager's work thread beside the chat" }));

  assert.equal(view.getByRole("button").textContent, "Work thread");
  assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_work", options: { split: true } }]);
});

for (const [label, threadId, coordinator] of [
  ["a manager's own thread, when it has no chat", "thr_1", manager("thr_1", "thr_1")],
  ["the work thread behind a chat", "thr_work", manager("thr_chat", "thr_work")],
  ["any other thread", "thr_other", manager("thr_chat", "thr_work")],
] as const) {
  test(`${label} shows no Work thread`, async () => {
    const view = mount(threadId, coordinator);
    await waitFor(() => assert.equal(view.rpcCalls.length, 1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    assert.equal(view.queryByRole("button"), null);
  });
}
