import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { coordinatorContract as contract, type ChatNotes } from "../../contract.ts";
import { noteIdSchema } from "../../model/chat/note.ts";

// A manager's note in its chat, under the summary bb draws as the message: its picture shown open,
// then a closed "Details · N min read" row that opens the details in place, as bb's Markdown draws
// them, with Copy for their Markdown at their foot; a press on a local file link in them opens bb's
// preview; a read that fails says so beside Retry.

const { notesDirective } = await import("./notes.tsx");

afterEach(cleanup);

const ID = noteIdSchema.parse("reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");
const WORK: ChatNotes["work"] = { threadId: "thr_work", projectId: "prj_1", hostId: "host_local", storageRootPath: "/storage/thr_work" };
const DETAILS = `## Why\n\n${"word ".repeat(460)}\n\n| check | state |\n| - | - |\n| CI | green |`;
const VISUAL = "```mermaid\ngraph TD; a-->b\n```";

/** The directive as bb mounts it in a chat message naming the note, over an RPC answering `answer` for it. */
function mount(answer: () => ChatNotes | null | Promise<ChatNotes | null>, clipboard: () => Promise<boolean> = async () => true) {
  const props = { attributes: { ids: ID }, source: `::rm-notes{ids="${ID}"}`, message: { id: "msg_1", threadId: "thr_chat", turnId: "turn_1", projectId: null }, openWorkspaceFile: null };
  return renderSlot(notesDirective, props, { experimental_rpcContract: contract, rpc: { chatNotes: answer }, experimental_copyToClipboard: clipboard });
}

/** The details open, with a local link bb's Markdown would draw for `href` in them. why added here: the test's Markdown draws text, and bb's draws a local link as a file:// anchor (BBP-262). */
async function withLink(href: string) {
  const view = mount(() => ({ work: WORK, notes: [{ id: ID, visual: null, details: "See the report." }] }));
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));
  const link = Object.assign(document.createElement("a"), { href, target: "_blank", textContent: "report.md" });
  view.getByTestId("bb-markdown").append(link);
  return { view, link };
}

const drawn = (view: ReturnType<typeof mount>) => view.queryAllByTestId("bb-markdown").map((element) => element.textContent);

test("a note with details shows a closed row, Details · its reading time, and nothing of the details until it opens; it opens in place and folds again", async () => {
  const view = mount(() => ({ work: WORK, notes: [{ id: ID, visual: null, details: DETAILS }] }));

  const row = await view.findByRole("button", { name: /Details/ });
  assert.equal(row.textContent, "Details· 2 min read");
  assert.equal(row.getAttribute("aria-expanded"), "false");
  assert.deepEqual(drawn(view), [], "closed, the details aren't drawn");

  fireEvent.click(row);
  assert.equal(row.getAttribute("aria-expanded"), "true");
  assert.deepEqual(drawn(view), [DETAILS]);

  fireEvent.click(row);
  assert.equal(row.getAttribute("aria-expanded"), "false");
  assert.equal(document.getElementById(row.getAttribute("aria-controls") ?? "")?.hasAttribute("inert"), true, "folded, the details are out of reach");
});

test("a visual shows open above the row; a note with a visual alone has no row", async () => {
  const both = mount(() => ({ work: WORK, notes: [{ id: ID, visual: VISUAL, details: DETAILS }] }));
  await both.findByRole("button", { name: /Details/ });
  assert.deepEqual(drawn(both), [VISUAL]);
  cleanup();

  const alone = mount(() => ({ work: WORK, notes: [{ id: ID, visual: VISUAL, details: null }] }));
  await waitFor(() => assert.deepEqual(drawn(alone), [VISUAL]));
  assert.equal(alone.queryByRole("button", { name: /Details/ }), null);
});

for (const [label, href, path] of [
  ["a POSIX path", "file:///storage/thr_work/report%20one.md", "/storage/thr_work/report one.md"],
  ["a Windows drive path", "file:///C:/work/report.md", "C:/work/report.md"],
  ["a Windows share", "file://server/share/report.md", "//server/share/report.md"],
]) {
  test(`a press on a local file link in the details opens the file in bb's preview, from the work thread's host: ${label}`, async () => {
    const { view, link } = await withLink(href);

    fireEvent.click(link);

    assert.deepEqual(view.navigateCalls, [{ method: "experimental_openFilePreview", options: { target: { kind: "host", hostId: "host_local", path }, location: null } }]);
  });
}

test("a press on a web link in the details is left to bb", async () => {
  const view = mount(() => ({ work: WORK, notes: [{ id: ID, visual: null, details: "See the docs." }] }));
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));
  const link = Object.assign(document.createElement("a"), { href: "https://example.com/docs", textContent: "docs" });
  link.addEventListener("click", (event) => event.preventDefault());
  view.getByTestId("bb-markdown").append(link);

  fireEvent.click(link);

  assert.deepEqual(view.navigateCalls, []);
});

test("Copy under the open details copies their Markdown, as the manager wrote it", async () => {
  const view = mount(() => ({ work: WORK, notes: [{ id: ID, visual: null, details: DETAILS }] }));
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));

  fireEvent.click(view.getByRole("button", { name: "Copy the details" }));

  await view.findByRole("button", { name: "Copied the details" });
  assert.deepEqual(view.experimental_clipboardWrites, [{ text: DETAILS }]);
});

test("Copy that bb's clipboard refuses says it couldn't copy", async () => {
  const view = mount(() => ({ work: WORK, notes: [{ id: ID, visual: null, details: DETAILS }] }), async () => false);
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));

  fireEvent.click(view.getByRole("button", { name: "Copy the details" }));

  await view.findByRole("button", { name: "Couldn't copy the details" });
});

test("opened at the bottom of a chat, the row stays where the reader pressed it while bb scrolls to the latest message, until the reader scrolls", async () => {
  const view = mount(() => ({ work: WORK, notes: [{ id: ID, visual: null, details: DETAILS }] }));
  const row = await view.findByRole("button", { name: /Details/ });
  // why stubbed: jsdom lays nothing out, so the test plays bb's scroller and where the row sits in it.
  const scroller = view.container;
  scroller.style.overflowY = "auto";
  const page = { scrollTop: 3_000, rowTop: 357 };
  Object.defineProperty(scroller, "scrollTop", { get: () => page.scrollTop, set: (value: number) => void (page.scrollTop = value) });
  row.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: page.rowTop - (page.scrollTop - 3_000), width: 100, height: 26 });

  fireEvent.click(row);
  page.scrollTop += 2_809; // bb holds the chat at its latest message as the details grow under the row
  fireEvent.scroll(scroller);

  assert.equal(row.getBoundingClientRect().top, 357, "bb's scroll is undone");
  fireEvent.wheel(document);
  page.scrollTop += 500;
  fireEvent.scroll(scroller);
  assert.equal(row.getBoundingClientRect().top, -143, "the reader's own scroll stands");
});

test("a read that fails says so beside Retry, and a Retry that reads shows the row", async () => {
  let fail = true;
  const view = mount(() => {
    if (fail) throw new Error("bb is restarting");
    return { work: WORK, notes: [{ id: ID, visual: null, details: DETAILS }] };
  });

  const alert = await view.findByRole("alert");
  assert.match(alert.textContent ?? "", /Could not read this message's details: .*bb is restarting/);
  fail = false;
  fireEvent.click(view.getByRole("button", { name: "Retry" }));

  await view.findByRole("button", { name: /Details/ });
  assert.equal(view.queryByRole("alert"), null);
});

test("a note whose manager is gone draws nothing", async () => {
  const view = mount(() => null);
  await waitFor(() => assert.equal(view.rpcCalls.length, 1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(view.container.textContent, "");
});
