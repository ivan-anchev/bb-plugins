import "../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, waitFor } from "@testing-library/react";
import { coordinatorContract as contract, type Coordinator } from "../../contract.ts";
import { coordinatorIdSchema } from "../../model/role.ts";

const { CoordinatorPanel } = await import("../panel/coordinator-panel.tsx");

afterEach(cleanup);

const COORDINATOR: Coordinator = { id: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"), threadId: "thr_manager", workThreadId: "thr_manager", projectId: "prj_1", description: null, avatar: { kind: "blob", shape: "circle", hue: "purple", expression: "neutral" } };

const land = (coordinators: Coordinator[]) =>
  renderSlot({ component: CoordinatorPanel }, { subPath: `issue/${COORDINATOR.id}/BBP-24` }, { experimental_rpcContract: contract, rpc: { coordinators: () => ({ coordinators, notStarted: [] }) } });

test("an issue link's page opens its regional manager's thread, once, and Back from the thread leads past the page, to the list", async () => {
  const view = land([COORDINATOR]);
  await view.findByText("BBP-24 opens in its regional manager's thread.");
  await waitFor(() => assert.ok(view.inspection.navigateCalls.some(({ method }) => method === "toThread")));
  const history = historyAfter(["thread thr_chat", `panel regional-managers/issue/${COORDINATOR.id}/BBP-24`], view.inspection.navigateCalls);
  assert.deepEqual(history.slice(-2), ["panel regional-managers/", "thread thr_manager"], "Back from the manager's thread is the list, which opens nothing; it was the link's page, which opened the thread again");
  assert.equal(history.length, 3, "and Back from the list is where the link was followed from");
});

function historyAfter(entries: readonly string[], calls: ReturnType<typeof land>["inspection"]["navigateCalls"]): string[] {
  return calls.reduce<string[]>((history, call) => {
    if (call.method === "toThread") return [...history, `thread ${call.threadId}`];
    if (call.method !== "toPluginPanel") return assert.fail(`unexpected ${call.method}`);
    const entry = `panel ${call.path}/${call.options?.subPath ?? ""}`;
    return call.options?.replace === true ? [...history.slice(0, -1), entry] : [...history, entry];
  }, [...entries]);
}

test("a link whose regional manager this bb server doesn't have says so, without claiming why it can't know, and leads to the list", async () => {
  const view = land([]);
  await view.findByText(/BBP-24's regional manager isn't on this bb server: it was deleted, or the link is from another\./);
  (await view.findByRole("button", { name: "See every regional manager" })).click();
  assert.deepEqual(view.inspection.navigateCalls, [{ method: "toPluginPanel", path: "regional-managers" }]);
});
