import "../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { JsonValue } from "@get-bb/plugin-sdk/app";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup } from "@testing-library/react";

const { pageTab } = await import("./page-tab.tsx");

afterEach(cleanup);

const open = (params: JsonValue | null) => renderSlot({ component: pageTab.component }, { threadId: "thr_chat", environment: null, params });

test("the page tab shows the opened page as the inline-vis page it was in the manager's thread", async () => {
  const view = open({ threadId: "thr_work", file: "visuals/chart.html" });

  assert.equal((await view.findByTestId("bb-markdown")).textContent, '::inline-vis{source="thread-storage" file="visuals/chart.html"}');
});

test("a page tab opened with no page says where pages open from", async () => {
  const view = open({ file: "visuals/chart.html" });

  await view.findByText("Open a page from Open in sidebar on it in the chat.");
  assert.equal(view.queryByTestId("bb-markdown"), null);
});
