import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createElement as h, Fragment } from "react";
import { boardTag, coordinatorContract as contract, noteTag, type Board, type ChatNotes, type Coordinator, type IssueRow } from "../../contract.ts";
import { rows } from "../../model/chat/news/batch.ts";
import { pointerOf } from "../../model/chat/news/pointer.ts";
import { noteIdSchema, type News } from "../../model/chat/note.ts";
import { decisionIdSchema } from "../../model/decision.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import { coordinatorIdSchema } from "../../model/role.ts";

// A manager's note in its chat, under the summary bb draws as the message: its picture shown open,
// then a closed, muted "Details" row that opens the details in place, as bb's Markdown draws
// them, with Copy for their Markdown at their foot; a press on a local file link in them opens bb's
// preview; a read that fails says so beside Retry.

const { notesDirective } = await import("./notes.tsx");

afterEach(() => {
  cleanup();
  board.issues = [];
});

const ID = noteIdSchema.parse("reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");
const MANAGER = coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");
const MANAGER_THREAD = "thr_manager";
const MANAGER_ROW: Coordinator = { id: MANAGER, threadId: MANAGER_THREAD, workThreadId: "thr_work", projectId: "prj_1", description: null, avatar: { kind: "blob", shape: "circle", hue: "purple", expression: "neutral" } };
const WORK: ChatNotes["work"] = { threadId: "thr_work", projectId: "prj_1", hostId: "host_local", storageRootPath: "/storage/thr_work" };
const DETAILS = `## Why\n\n${"word ".repeat(460)}\n\n| check | state |\n| - | - |\n| CI | green |`;
const VISUAL = "```mermaid\ngraph TD; a-->b\n```";

/** The manager's board as its read answers, which a test changes as the board does, then says so with bb's invalidation. */
const board: { issues: IssueRow[] } = { issues: [] };
const issueRow = (raw: string, fields: Partial<IssueRow>): IssueRow => ({ id: issueIdSchema.parse(raw), kind: "build", parentId: null, subIssues: null, blockedBy: [], blocks: [], title: `Issue ${raw}`, status: "todo", needsYou: null, headline: null, agent: null, pr: null, jira: null, ...fields });

/** The manager as the plugin lists it: its chat, the thread the message is in, before its work thread. */
const CHAT_ROW: Coordinator = { ...MANAGER_ROW, threadId: "thr_chat", workThreadId: "thr_work" };

/**
 * The directive as bb mounts it in a chat message of thr_chat naming the notes `ids`, over an RPC
 * answering `answer` for them, the manager's board read, and the managers' list (by default with thr_chat its chat).
 */
function mount(answer: () => ChatNotes | null | Promise<ChatNotes | null>, clipboard: () => Promise<boolean> = async () => true, managers: Coordinator[] = [CHAT_ROW], ids: readonly string[] = [ID]) {
  const props = { attributes: { ids: ids.join(",") }, source: `::rm-notes{ids="${ids.join(",")}"}`, message: { id: "msg_1", threadId: "thr_chat", turnId: "turn_1", projectId: null }, openWorkspaceFile: null };
  const read = (): Board => ({ verify: true, ownEdits: null, prUnavailable: null, decisions: [], issues: board.issues });
  return renderSlot(notesDirective, props, { pluginId: "regional-manager", experimental_rpcContract: contract, rpc: { chatNotes: answer, board: read, coordinators: () => ({ coordinators: managers, notStarted: [] }) }, experimental_copyToClipboard: clipboard });
}

/** The details open, with a local link bb's Markdown would draw for `href` in them. why added here: the test's Markdown draws text, and bb's draws a local link as a file:// anchor (BBP-262). */
async function withLink(href: string) {
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: "See the report." }, news: null } }));
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));
  const link = Object.assign(document.createElement("a"), { href, target: "_blank", textContent: "report.md" });
  view.getByTestId("bb-markdown").append(link);
  return { view, link };
}

/** What bb's Markdown draws of the manager's words, a subject's issue link aside. */
const drawn = (view: ReturnType<typeof mount>) =>
  view
    .queryAllByTestId("bb-markdown")
    .filter((element) => element.closest(".rmi-subject") === null)
    .map((element) => element.textContent);
/** An issue's chat link, as the manager writes it and bb's Markdown draws it, so the chat-links overlay gives it its glyph, card and press. */
const LINK = (id: string) => `[${id}](/plugins/regional-manager/regional-managers/issue/${MANAGER}/${id})`;
/**
 * The chip's link as bb's Markdown draws it in a message: an anchor in its Markdown preview. why
 * drawn here: the test's Markdown draws text (BBP-28, BBP-262).
 */
function renderedLink(box: Element): HTMLAnchorElement {
  const markdown = box.querySelector(".rmi-subject-link [data-testid=bb-markdown]") ?? assert.fail("no chip link");
  markdown.setAttribute("data-markdown-preview", "");
  const anchor = Object.assign(document.createElement("a"), { textContent: "BBP-14" });
  anchor.setAttribute("href", `/plugins/regional-manager/regional-managers/issue/${MANAGER}/BBP-14`);
  markdown.replaceChildren(anchor);
  return anchor;
}
/** A batch row's box: its chevron, chip, button and time. */
const boxOf = (button: HTMLElement | undefined) => button?.closest(".rmi-rowbox") ?? assert.fail("no row box");

test("a note with details shows a closed row that reads just Details, and nothing of the details until it opens; it opens in place and folds again", async () => {
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: DETAILS }, news: null } }));

  const row = await view.findByRole("button", { name: /Details/ });
  assert.equal(row.textContent, "Details", "no reading time, nor any other words");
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
  const both = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: VISUAL, details: DETAILS }, news: null } }));
  await both.findByRole("button", { name: /Details/ });
  assert.deepEqual(drawn(both), [VISUAL]);
  cleanup();

  const alone = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: VISUAL, details: null }, news: null } }));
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
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: "See the docs." }, news: null } }));
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));
  const link = Object.assign(document.createElement("a"), { href: "https://example.com/docs", textContent: "docs" });
  link.addEventListener("click", (event) => event.preventDefault());
  view.getByTestId("bb-markdown").append(link);

  fireEvent.click(link);

  assert.deepEqual(view.navigateCalls, []);
});

test("Copy under the open details copies their Markdown, as the manager wrote it", async () => {
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: DETAILS }, news: null } }));
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));

  fireEvent.click(view.getByRole("button", { name: "Copy the details" }));

  await view.findByRole("button", { name: "Copied the details" });
  assert.deepEqual(view.experimental_clipboardWrites, [{ text: DETAILS }]);
});

test("Copy that bb's clipboard refuses says it couldn't copy", async () => {
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: DETAILS }, news: null } }), async () => false);
  fireEvent.click(await view.findByRole("button", { name: /Details/ }));

  fireEvent.click(view.getByRole("button", { name: "Copy the details" }));

  await view.findByRole("button", { name: "Couldn't copy the details" });
});

test("opening and closing a row leaves the chat's scroll to bb: it writes no scroll of its own, whatever bb does as the details grow", async () => {
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: DETAILS }, news: null } }));
  const row = await view.findByRole("button", { name: /Details/ });
  // why stubbed: jsdom lays nothing out, so the test plays bb's scroller, held at the chat's latest message, and where the row sits in it.
  // why no write may land: bb holds a chat at its latest message and undoes, as it next lays out, any scroll it didn't make, so a plugin
  // that kept the row in place fought it every frame, and the chat jumped (BBP-327).
  const scroller = view.container;
  scroller.style.overflowY = "auto";
  const page = { scrollTop: 3_000, rowTop: 357 };
  const writes: number[] = [];
  Object.defineProperty(scroller, "scrollTop", { get: () => page.scrollTop, set: (value: number) => void writes.push(value) });
  row.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: page.rowTop - (page.scrollTop - 3_000), width: 100, height: 26 });

  fireEvent.click(row);
  page.scrollTop += 2_809; // bb follows the details down as they grow under the row
  fireEvent.scroll(scroller);
  fireEvent.click(row);
  page.scrollTop -= 2_809; // and back up as they fold
  fireEvent.scroll(scroller);

  assert.deepEqual(writes, []);
});

test("a read that fails says so beside Retry, and a Retry that reads shows the row", async () => {
  let fail = true;
  const view = mount(() => {
    if (fail) throw new Error("bb is restarting");
    return { coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: DETAILS }, news: null } };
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

// News: one note shows what it is about and when it was written above its picture and details; a
// batch shows a line of facts counting its updates, then a card with a row per subject: its chip,
// its latest summary on one line, its time and how many it replaced; each opens on its own to the
// summary whole, its picture and its details, then Earlier, each replaced update dated with its own
// Details row. An issue's chip is its live status, which changes as the board does.

const ID_2 = noteIdSchema.parse("reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b11");
const ID_3 = noteIdSchema.parse("reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b12");
const TODAY_1410 = new Date().setHours(14, 10, 0, 0);
const TODAY_1414 = new Date().setHours(14, 14, 0, 0);
const TODAY_1538 = new Date().setHours(15, 38, 0, 0);
const shown = (at: number) => new Date(at).toLocaleString([], { timeStyle: "short" });
const BBP_14 = { kind: "issue", issueId: issueIdSchema.parse("BBP-14") } as const;
const update = (id: typeof ID, summary: string, at: number, more: { visual?: string; details?: string } = {}) => ({ id, summary, at, visual: more.visual ?? null, details: more.details ?? null });

test("one piece of news shows what it is about and its time above its details; an answer shows neither", async () => {
  board.issues = [issueRow("BBP-14", { status: "in-progress" })];
  const news = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: DETAILS }, news: { at: TODAY_1410, about: BBP_14 } } }));
  await news.findByRole("button", { name: /Details/ });
  await waitFor(() => assert.equal(news.container.querySelector(".rmi-notes-facts")?.textContent, `${LINK("BBP-14")}· In progress·${shown(TODAY_1410)}`));
  cleanup();

  const answer = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "note", note: { id: ID, visual: null, details: DETAILS }, news: null } }));
  await answer.findByRole("button", { name: /Details/ });
  assert.equal(answer.container.querySelector(".rmi-notes-facts"), null);
});

test("a batch counts its updates, earlier ones included, then shows a closed row per subject: its chip, its latest summary's words on one line, its time and how many it replaced", async () => {
  board.issues = [issueRow("BBP-14", { status: "in-progress" })];
  const summary = "[BBP-15](/plugins/regional-manager/regional-managers/issue/x/BBP-15) handed off **its** report.";
  const view = mount(() => ({
    coordinatorId: MANAGER,
    work: WORK,
    message: {
      kind: "batch",
      rows: [
        { about: { kind: "words", words: "the release" }, latest: update(ID, summary, TODAY_1538, { visual: VISUAL, details: DETAILS }), earlier: [] },
        { about: BBP_14, latest: update(ID_2, "BBP-14's CI is green.", TODAY_1414), earlier: [update(ID_3, "BBP-14's CI is running.", TODAY_1410, { details: "On Node 22." })] },
      ],
    },
  }));

  const [first, second] = await view.findAllByRole("button", { name: /BBP-1[45]/ });
  assert.equal(view.container.querySelector(".rmi-notes-facts")?.textContent, `3 updates · ${shown(TODAY_1410)} to ${shown(TODAY_1538)}`);
  assert.equal(first?.textContent, "BBP-15 handed off its report.", "the button is the summary's words, no Markdown");
  assert.equal(boxOf(first).textContent, `the releaseBBP-15 handed off its report.${shown(TODAY_1538)}`, "the subject's words, the summary and its time");
  await waitFor(() => assert.equal(boxOf(second).textContent, `${LINK("BBP-14")}· In progressBBP-14's CI is green.${shown(TODAY_1414)} · 1 earlier`));
  assert.equal(second?.querySelector(".rmi-subject"), null, "the issue's link is beside the row's button, never inside it");
  assert.deepEqual([first?.getAttribute("aria-expanded"), second?.getAttribute("aria-expanded")], ["false", "false"]);
  assert.deepEqual(drawn(view), []);

  fireEvent.click(first ?? assert.fail("no first row"));
  assert.deepEqual([first?.getAttribute("aria-expanded"), second?.getAttribute("aria-expanded")], ["true", "false"]);
  assert.deepEqual(drawn(view), [summary, VISUAL, DETAILS]);
  assert.equal(view.queryByRole("region", { name: "Earlier" }), null, "a row that replaced nothing has no Earlier");
});

test("an answer carrying news shows its Details row, then the news' facts and a row per subject, in that order; one carried update shows as a row too", async () => {
  board.issues = [issueRow("BBP-14", { status: "in-progress" })];
  const rowsOf = (view: ReturnType<typeof mount>) => [...view.container.querySelectorAll(".rmi-news-line")].map((line) => line.textContent);
  const view = mount(() => ({
    coordinatorId: MANAGER,
    work: WORK,
    message: {
      kind: "answer",
      note: { id: ID, visual: null, details: DETAILS },
      rows: [
        { about: BBP_14, latest: update(ID_2, "BBP-14's CI is green.", TODAY_1538), earlier: [] },
        { about: { kind: "words", words: "the release" }, latest: update(ID_3, "0.57.0 is out.", TODAY_1410), earlier: [] },
      ],
    },
  }));

  const details = await view.findByRole("button", { name: /Details/ });
  const facts = view.container.querySelector(".rmi-notes-facts") ?? assert.fail("no facts");
  assert.equal(details.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING, "the answer's Details, then the news");
  assert.equal(facts.textContent, `2 updates · ${shown(TODAY_1410)} to ${shown(TODAY_1538)}`);
  assert.deepEqual(rowsOf(view), ["BBP-14's CI is green.", "0.57.0 is out."]);
  cleanup();

  const one = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "answer", note: { id: ID, visual: null, details: null }, rows: [{ about: BBP_14, latest: update(ID_2, "BBP-14's CI is green.", TODAY_1538), earlier: [] }] } }));
  await one.findByRole("button", { name: /BBP-14's CI/ });
  assert.equal(one.queryByRole("button", { name: /Details/ }), null, "an answer with no details has no Details row");
  assert.equal(one.container.querySelector(".rmi-notes-facts")?.textContent, `1 update · ${shown(TODAY_1538)}`);
  assert.deepEqual(rowsOf(one), ["BBP-14's CI is green."]);
});

test("a row's button keeps its name, the summary's words, when it opens and its words hide", async () => {
  const summary = "**BBP-14's** CI is [green](https://ci.example/1).";
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "batch", rows: [{ about: BBP_14, latest: update(ID_2, summary, TODAY_1414), earlier: [update(ID_3, "Running.", TODAY_1410)] }] } }));
  const name = "BBP-14's CI is green.";
  const row = await view.findByRole("button", { name, expanded: false });

  fireEvent.click(row);

  assert.equal(view.getByRole("button", { name, expanded: true }), row);
  assert.equal(row.getAttribute("aria-label"), name, "named apart from the words CSS hides once it opens");
});

test("an opened row shows its latest update whole, then Earlier: each replaced update with its time, its summary and its own Details row", async () => {
  const view = mount(() => ({
    coordinatorId: MANAGER,
    work: WORK,
    message: { kind: "batch", rows: [{ about: BBP_14, latest: update(ID_2, "BBP-14's CI is green.", TODAY_1414, { details: "All checks." }), earlier: [update(ID_3, "BBP-14's CI is running.", TODAY_1410, { details: "On Node 22." })] }] },
  }));
  const row = await view.findByRole("button", { name: /CI is green/ });

  fireEvent.click(row);

  const earlier = view.getByRole("region", { name: "Earlier" });
  assert.equal(earlier.querySelector(".rmi-earlier-time")?.textContent, shown(TODAY_1410));
  assert.deepEqual(drawn(view), ["BBP-14's CI is green.", "All checks.", "BBP-14's CI is running."], "Earlier's details stay folded");
  fireEvent.click(within(earlier).getByRole("button", { name: /Details/ }));
  assert.deepEqual(drawn(view), ["BBP-14's CI is green.", "All checks.", "BBP-14's CI is running.", "On Node 22."]);
});

test("a question and an update on one issue draw one row for it: the question's line with Needs you, the update under its Earlier; the facts count both", async () => {
  board.issues = [issueRow("BBP-14", { status: "in-progress", needsYou: "Ship the prototype as is?" })];
  const question = pointerOf("regional-manager", MANAGER, { id: decisionIdSchema.parse("d1"), issueId: issueIdSchema.parse("BBP-14"), question: "Ship the prototype as is?", askedAt: TODAY_1410 }, ID);
  const ready: News = { id: ID_2, coordinatorId: MANAGER, summary: "The Details prototype is ready.", visual: null, details: null, urgency: "news", at: TODAY_1414, about: BBP_14, asks: null };
  // why through the plugin's own rows: they decide which notes share a row, and the directive draws what they give.
  const [first, ...more] = rows([question, ready]).map(({ latest, earlier }) => ({ about: latest.about, latest: update(latest.id, latest.summary, latest.at), earlier: earlier.map((note) => update(note.id, note.summary, note.at)) }));
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "batch", rows: [first ?? assert.fail("no row"), ...more] } }), undefined, [CHAT_ROW], [ID, ID_2]);

  const row = await view.findByRole("button", { name: "I have a question for you on BBP-14: Ship the prototype as is?" });
  assert.equal(view.container.querySelectorAll(".rmi-news-line").length, 1, "one row for the issue");
  assert.equal(view.container.querySelector(".rmi-notes-facts")?.textContent, `2 updates · ${shown(TODAY_1410)} to ${shown(TODAY_1414)}`);
  await waitFor(() => assert.equal(boxOf(row).textContent, `${LINK("BBP-14")}· Needs youI have a question for you on BBP-14: Ship the prototype as is?${shown(TODAY_1410)} · 1 earlier`));

  fireEvent.click(row);

  assert.deepEqual(drawn(view), [question.summary, "The Details prototype is ready."], "the question whole, its issue link in it, then the update");
  assert.equal(within(view.getByRole("region", { name: "Earlier" })).getByTestId("bb-markdown").textContent, "The Details prototype is ready.");
});

test("an issue's chip shows its status as the board reads now, and changes as the board does, with no new message", async () => {
  board.issues = [issueRow("BBP-14", { status: "in-progress" })];
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "batch", rows: [{ about: BBP_14, latest: update(ID_2, "BBP-14's CI is green.", TODAY_1414), earlier: [update(ID_3, "Running.", TODAY_1410)] }] } }));
  const chip = async () => boxOf(await view.findByRole("button", { name: /CI is green/ })).querySelector(".rmi-subject-status")?.textContent;
  await waitFor(async () => assert.equal(await chip(), "· In progress"));
  const chatReads = view.rpcCalls.filter(({ method }) => method === "chatNotes").length;

  board.issues = [issueRow("BBP-14", { status: "done" })];
  await view.behavior.experimental_invalidateRpc([boardTag(MANAGER)]);

  await waitFor(async () => assert.equal(await chip(), "· Done"));
  board.issues = [issueRow("BBP-14", { status: "done", needsYou: "Your call on the merge" })];
  await view.behavior.experimental_invalidateRpc([boardTag(MANAGER)]);
  await waitFor(async () => assert.equal(await chip(), "· Needs you"));
  assert.equal(view.rpcCalls.filter(({ method }) => method === "chatNotes").length, chatReads, "the message isn't read again");
});

test("pressing a row's issue link opens the issue's tab and leaves the row folded: the link is its own press, beside the row's button", async () => {
  const { issueLinks } = await import("../chat-links/issue-links.tsx");
  const { paneMarker } = await import("../chat-links/panes.tsx");
  board.issues = [issueRow("BBP-14", { title: "CI on Node 22", status: "in-progress" })];
  const opened: string[] = [];
  const message = { id: "msg_1", threadId: MANAGER_THREAD, turnId: "turn_1", projectId: null };
  const answer = (): ChatNotes => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "batch", rows: [{ about: BBP_14, latest: update(ID_2, "Green.", TODAY_1414), earlier: [update(ID_3, "Running.", TODAY_1410)] }] } });
  // why the overlay and a pane: the press is the chat-links overlay's, which opens the tab in the manager's pane, as in bb.
  const Window = () =>
    h(
      Fragment,
      null,
      h(issueLinks.component, {}),
      h("section", null, h(paneMarker.component, { threadId: MANAGER_THREAD, projectId: "prj_1", environment: null }), h(notesDirective.component, { attributes: { ids: ID }, source: `::rm-notes{ids="${ID}"}`, message, openWorkspaceFile: null })),
    );
  const view = renderSlot({ component: Window }, {}, {
    pluginId: "regional-manager",
    experimental_rpcContract: contract,
    rpc: { chatNotes: answer, board: (): Board => ({ verify: true, ownEdits: null, prUnavailable: null, decisions: [], issues: board.issues }), coordinators: () => ({ coordinators: [MANAGER_ROW], notStarted: [] }) },
    experimental_panel: { openTab: ({ title }) => (opened.push(title ?? ""), true) },
  });
  const row = await view.findByRole("button", { name: /Green/ });
  const link = renderedLink(boxOf(row));

  await waitFor(() => assert.ok(link.querySelector(".rmi-issue-glyph"), "the overlay took it for an issue link"));
  fireEvent.click(link);

  await waitFor(() => assert.deepEqual(opened, ["BBP-14 CI on Node 22"]));
  assert.equal(row.getAttribute("aria-expanded"), "false");
  fireEvent.click(row);
  assert.equal(row.getAttribute("aria-expanded"), "true");
});

test("an issue its board has none of shows its link alone", async () => {
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "batch", rows: [{ about: BBP_14, latest: update(ID_2, "Green.", TODAY_1414), earlier: [update(ID_3, "Running.", TODAY_1410)] }] } }));
  const row = await view.findByRole("button", { name: /Green/ });
  await waitFor(() => assert.equal(view.rpcCalls.filter(({ method }) => method === "board").length, 1));
  assert.equal(boxOf(row).querySelector(".rmi-subject")?.textContent, LINK("BBP-14"));
});

test("a batch spanning days shows the date of a time that isn't today's", async () => {
  const yesterday = TODAY_1410 - 24 * 60 * 60_000;
  const view = mount(() => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "batch", rows: [{ about: null, latest: update(ID, "Newer.", TODAY_1538), earlier: [] }, { about: null, latest: update(ID_2, "Older.", yesterday), earlier: [] }] } }));
  await view.findByRole("button", { name: /Newer/ });
  const dated = new Date(yesterday).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  assert.equal(view.container.querySelector(".rmi-notes-facts")?.textContent, `2 updates · ${dated} to ${shown(TODAY_1538)}`);
});

// Show in work thread on a batch's rows: each opened row's latest update, and each update under
// Earlier, that the work thread can show the turn of opens it there in a split on the right; one
// with no turn offers none. A note with nothing beyond its summary draws nothing, and reads nothing.

test("an opened row offers Show in work thread beside Copy, and each earlier update its own, each opening the work thread at the turn that wrote it; an update with no turn offers none", async () => {
  const view = mount(() => ({
    coordinatorId: MANAGER,
    work: WORK,
    message: {
      kind: "batch",
      rows: [
        { about: BBP_14, latest: { ...update(ID_2, "BBP-14's CI is green.", TODAY_1414, { details: "All checks." }), opensAt: 52 }, earlier: [{ ...update(ID_3, "BBP-14's CI is running.", TODAY_1410), opensAt: 31 }] },
        { about: null, latest: update(ID, "Cap images at 640px?", TODAY_1538), earlier: [] },
      ],
    },
  }));
  const [green, pointer] = await view.findAllByRole("button", { expanded: false });
  assert.equal(view.queryByRole("button", { name: "Show in work thread" }), null, "folded, a row shows none");

  fireEvent.click(green ?? assert.fail("no row"));
  const opened = green?.closest(".rmi-notes-details") ?? assert.fail("no row");
  const foot = within(opened.querySelector(".rmi-notes-foot") ?? assert.fail("no foot"));
  assert.deepEqual(
    foot.getAllByRole("button").map((button) => button.getAttribute("aria-label")),
    ["Show in work thread", "Copy the details"],
  );
  fireEvent.click(foot.getByRole("button", { name: "Show in work thread" }));
  fireEvent.click(within(view.getByRole("region", { name: "Earlier" })).getByRole("button", { name: "Show in work thread" }));
  assert.deepEqual(view.navigateCalls, [
    { method: "toThread", threadId: "thr_work", options: { split: true, messageSeq: 52 } },
    { method: "toThread", threadId: "thr_work", options: { split: true, messageSeq: 31 } },
  ]);

  fireEvent.click(pointer ?? assert.fail("no second row"));
  assert.equal(view.getAllByRole("button", { name: "Show in work thread" }).length, 2, "the second row opened, with no turn, adds none");
});

test("a note's line that names a summary alone draws nothing, and reads nothing", async () => {
  const props = { attributes: { ids: ID, only: "summary" }, source: `::rm-notes{ids="${ID}" only="summary"}`, message: { id: "msg_1", threadId: "thr_chat", turnId: "turn_1", projectId: null }, openWorkspaceFile: null };
  const view = renderSlot(notesDirective, props, { pluginId: "regional-manager", experimental_rpcContract: contract, rpc: { chatNotes: () => null } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([view.container.textContent, view.rpcCalls.length], ["", 0]);
});

test("a row whose turn is found while it shows offers Show in work thread once the plugin says its note changed, still open", async () => {
  const anchored = { current: false };
  const view = mount(() => ({
    coordinatorId: MANAGER,
    work: WORK,
    message: { kind: "batch", rows: [{ about: BBP_14, latest: { ...update(ID_2, "BBP-14's CI is green.", TODAY_1414), ...(anchored.current ? { opensAt: 54 } : {}) }, earlier: [{ ...update(ID_3, "BBP-14's CI is running.", TODAY_1410), opensAt: 39 }] }] },
  }), async () => true, [CHAT_ROW], [ID_3, ID_2]);
  fireEvent.click(await view.findByRole("button", { name: /CI is green/, expanded: false }));
  assert.equal(view.getAllByRole("button", { name: "Show in work thread" }).length, 1, "the earlier update's alone, before its turn ends");

  anchored.current = true;
  await view.behavior.experimental_invalidateRpc([noteTag(ID_2)]);

  await waitFor(() => assert.equal(view.getAllByRole("button", { name: "Show in work thread" }).length, 2));
  assert.equal(view.getByRole("button", { name: /CI is green/ }).getAttribute("aria-expanded"), "true", "the row stays open");
  fireEvent.click(view.getAllByRole("button", { name: "Show in work thread" })[0] ?? assert.fail("no action"));
  assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_work", options: { split: true, messageSeq: 54 } }]);
});

test("in a chat that is no longer the manager's, switched off and archived, no row offers Show in work thread", async () => {
  const view = mount(
    () => ({ coordinatorId: MANAGER, work: WORK, message: { kind: "batch", rows: [{ about: BBP_14, latest: { ...update(ID_2, "BBP-14's CI is green.", TODAY_1414), opensAt: 54 }, earlier: [{ ...update(ID_3, "BBP-14's CI is running.", TODAY_1410), opensAt: 39 }] }] } }),
    async () => true,
    [{ ...CHAT_ROW, threadId: "thr_work" }],
  );
  fireEvent.click(await view.findByRole("button", { name: /CI is green/, expanded: false }));
  await waitFor(() => assert.ok(view.rpcCalls.some(({ method }) => method === "coordinators")));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(view.queryByRole("button", { name: "Show in work thread" }), null);
});
