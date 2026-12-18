import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { BlobAvatar, type Expression } from "blob-avatar";
import { createElement, Fragment, useState } from "react";
import { COORDINATORS_TAG, coordinatorContract as contract, type Coordinator } from "../../contract.ts";
import type { Avatar } from "../../model/profile/avatar.ts";
import type { Profile } from "../../model/profile/profile.ts";
import { coordinatorIdSchema } from "../../model/role.ts";
import { openStore } from "../../server/store/store.ts";
import { freshStore, MANAGER } from "../../server/store/test-store.ts";
import { coordinating } from "../../server/test-harness.ts";
import { PROJECT, sidebarThread } from "../test-sidebar.ts";

// The context row of a regional manager's thread names it: its icon and its name, never its
// description. Pressing them opens its profile's editor below the row, as bb toggles a segment's
// details; Save and Cancel close it, and the focus goes back to them.

const { managerSegment } = await import("./manager-segment.tsx");

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** bb's context row around the segment: its summary, then its details, expanded by its toggle. */
function ContextRow({ threadId }: { threadId: string }) {
  const [isExpanded, setExpanded] = useState(false);
  const props = { threadId, projectId: PROJECT.id, environment: null, segments: [], isExpanded, onToggle: () => setExpanded((expanded) => !expanded), toggleRef: () => {}, collapseRef: () => {} };
  return createElement(Fragment, null, createElement(managerSegment.summary, props), createElement(managerSegment.details, props));
}

/**
 * The row of a thread, over a plugin with one started regional manager, thr_1's, which keeps every
 * profile it is sent, as setProfile does but for the title, which bb keeps, once `saved` settles.
 */
function mount(threadId: string, saved: Promise<void> = Promise.resolve(), avatar: Avatar = { kind: "blob", shape: "bear", hue: "green", expression: "neutral" }) {
  let coordinator: Coordinator = { id: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"), threadId: "thr_1", workThreadId: "thr_1", projectId: PROJECT.id, description: "Moves webhooks off cron.", avatar };
  const saves: Profile[] = [];
  const rpc = {
    coordinators: () => ({ coordinators: [coordinator], notStarted: [] }),
    setProfile: async (input: unknown) => {
      await saved;
      const { profile } = contract.setProfile.input.parse(input);
      saves.push(profile);
      coordinator = { ...coordinator, description: profile.description, avatar: profile.avatar };
      return {};
    },
  };
  const view = renderSlot({ component: ContextRow }, { threadId }, { experimental_rpcContract: contract, rpc, sidebarThreads: { status: "ready", threads: [sidebarThread("thr_1", "Webhooks")], projects: [PROJECT] } });
  return { view, saves };
}

test("a regional manager's thread shows its blob and its name, and not its description", async () => {
  const { view } = mount("thr_1");

  assert.ok(await view.findByText("Webhooks"));
  assert.ok(view.container.querySelector('[fill="#5ac078"]'), "its green blob");
  assert.equal(view.queryByText("Moves webhooks off cron."), null);
});

/** The shapes a blob's SVG draws, its face's included: what tells one face from another. */
const drawnPaths = (svg: Element | null | undefined) => [...(svg?.querySelectorAll("path") ?? [])].map((path) => path.getAttribute("d"));

/** The paths blob-avatar itself draws for a still cat in purple with `expression`. */
function catPaths(expression: Expression) {
  const { container, unmount } = render(createElement(BlobAvatar, { shape: "cat", color: "#895df3", expression, animation: "idle", paused: true }));
  const paths = drawnPaths(container.querySelector("svg"));
  unmount();
  return paths;
}

test("a manager stored in a hue and a face of the earlier releases still shows its blob, its shape kept, in the closest of the user's colours, with the neutral face", async () => {
  const { db, storage } = freshStore();
  db.prepare("UPDATE coordinators SET avatar = ? WHERE id = ?").run(JSON.stringify({ kind: "blob", shape: "cat", hue: "violet", expression: "happy" }), MANAGER);
  const stored = openStore(storage).coordinator(MANAGER);
  assert.ok(stored);

  const { view } = mount("thr_1", Promise.resolve(), stored.avatar);

  assert.ok(await view.findByText("Webhooks"));
  const body = view.container.querySelector('[fill="#895df3"]');
  assert.ok(body, "its purple blob");
  assert.deepEqual(stored.avatar, { kind: "blob", shape: "cat", hue: "purple", expression: "neutral" });
  const drawn = drawnPaths(body.closest("svg"));
  assert.deepEqual(drawn, catPaths("neutral"), "the neutral face");
  assert.notDeepEqual(drawn, catPaths("happy"), "a face the test can tell apart");
});

test("any other thread shows nothing", async () => {
  const { view } = mount("thr_other");

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(view.container.textContent, "");
});

test("pressing the blob and name opens the profile's editor on the name, and Save sends the changed profile, closes it and gives the focus back to them", async () => {
  const { view, saves } = mount("thr_1");
  const toggle = await view.findByRole("button", { name: "Webhooks, edit profile" });
  // why focus first: a click focuses the button in a browser, and jsdom's doesn't.
  toggle.focus();
  fireEvent.click(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  const name = view.getByRole("textbox", { name: "Name" });
  assert.ok(document.activeElement === name, "the focus the toggle had moves to the name");

  fireEvent.change(name, { target: { value: "Webhooks v2" } });
  fireEvent.click(view.getByRole("radio", { name: "Cat" }));
  fireEvent.click(view.getByRole("radio", { name: "Teal" }));
  view.getByRole("button", { name: "Save" }).focus();
  await act(async () => fireEvent.click(view.getByRole("button", { name: "Save" })));
  await act(() => view.experimental_invalidateRpc([COORDINATORS_TAG]));

  assert.deepEqual(saves, [{ name: "Webhooks v2", description: "Moves webhooks off cron.", avatar: { kind: "blob", shape: "cat", hue: "teal", expression: "neutral" } }]);
  assert.equal(view.queryByRole("form", { name: "Edit profile" }), null);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.ok(document.activeElement === toggle, "the focus goes back to the toggle");
  await waitFor(() => assert.ok(view.container.querySelector('[fill="#55b5a4"]'), "the new teal blob"));
});

test("Esc closes an edit nothing changed in, with the focus back on the toggle; Cancel drops one that has changes", async () => {
  const { view, saves } = mount("thr_1");
  const toggle = await view.findByRole("button", { name: "Webhooks, edit profile" });
  toggle.focus();
  fireEvent.click(toggle);
  fireEvent.keyDown(view.getByRole("textbox", { name: "Name" }), { key: "Escape" });
  assert.equal(view.queryByRole("form", { name: "Edit profile" }), null);
  assert.ok(document.activeElement === toggle);

  fireEvent.click(toggle);
  const description = view.getByRole("textbox", { name: "Description" });
  fireEvent.change(description, { target: { value: "Half typed" } });
  fireEvent.keyDown(description, { key: "Escape" });
  assert.ok(view.getByRole("form", { name: "Edit profile" }), "a changed edit stays open");
  view.getByRole("button", { name: "Cancel" }).focus();
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));

  assert.deepEqual(saves, []);
  assert.equal(view.queryByRole("form", { name: "Edit profile" }), null);
  assert.ok(document.activeElement === toggle);
  assert.equal(localStorage.length, 0);
});

test("a save that lands after Cancel leaves the editor closed", async () => {
  let land!: () => void;
  const { view } = mount("thr_1", new Promise((resolve) => (land = resolve)));
  const toggle = await view.findByRole("button", { name: "Webhooks, edit profile" });
  fireEvent.click(toggle);
  fireEvent.change(view.getByRole("textbox", { name: "Description" }), { target: { value: "Saved later" } });
  await act(async () => fireEvent.click(view.getByRole("button", { name: "Save" })));
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  assert.equal(toggle.getAttribute("aria-expanded"), "false");

  await act(async () => land());

  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(view.queryByRole("form", { name: "Edit profile" }), null);
});

test("a save that lands after the editor was closed and opened again leaves the new edit open, as typed", async () => {
  let land!: () => void;
  const { view } = mount("thr_1", new Promise((resolve) => (land = resolve)));
  const toggle = await view.findByRole("button", { name: "Webhooks, edit profile" });
  fireEvent.click(toggle);
  fireEvent.change(view.getByRole("textbox", { name: "Description" }), { target: { value: "First" } });
  await act(async () => fireEvent.click(view.getByRole("button", { name: "Save" })));
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  fireEvent.change(view.getByRole("textbox", { name: "Description" }), { target: { value: "Newer" } });

  await act(async () => land());

  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  const description = view.getByRole("textbox", { name: "Description" });
  assert.ok(description instanceof HTMLTextAreaElement);
  assert.equal(description.value, "Newer");
});

test("an edit left open outlives the row, as when bb redraws it", async () => {
  const first = mount("thr_1");
  fireEvent.click(await first.view.findByRole("button", { name: "Webhooks, edit profile" }));
  fireEvent.change(first.view.getByRole("textbox", { name: "Description" }), { target: { value: "Half typed" } });
  cleanup();

  const again = mount("thr_1");
  fireEvent.click(await again.view.findByRole("button", { name: "Webhooks, edit profile" }));
  const description = again.view.getByRole("textbox", { name: "Description" });
  assert.ok(description instanceof HTMLTextAreaElement);
  assert.equal(description.value, "Half typed");
});

// ---- the Chat switch, in the editor as bb mounts it in the manager's thread ----------------------

/**
 * The row of the manager's own thread thr_1, open on its editor, over a plugin whose setChat runs
 * `setChat`: on success the manager's thread is its chat thr_chat from then on, and bb invalidates
 * the managers' read, as the server's switch does before it answers.
 */
async function switching(setChat: () => void) {
  let coordinator: Coordinator = { id: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"), threadId: "thr_1", workThreadId: "thr_1", projectId: PROJECT.id, description: null, avatar: { kind: "blob", shape: "bear", hue: "green", expression: "neutral" } };
  const invalidated: { view: ReturnType<typeof renderSlot> | null } = { view: null };
  const rpc = {
    coordinators: () => ({ coordinators: [coordinator], notStarted: [] }),
    setChat: async () => {
      setChat();
      coordinator = { ...coordinator, threadId: "thr_chat" };
      await invalidated.view?.experimental_invalidateRpc([COORDINATORS_TAG]);
      return { threadId: "thr_chat" };
    },
  };
  const threads = [sidebarThread("thr_1", "Webhooks"), { ...sidebarThread("thr_chat", "Webhooks"), providerId: "rm-chat-claude-code" }];
  const view = renderSlot({ component: ContextRow }, { threadId: "thr_1" }, { experimental_rpcContract: contract, rpc, sidebarThreads: { status: "ready", threads, projects: [PROJECT] } });
  invalidated.view = view;
  fireEvent.click(await view.findByRole("button", { name: "Webhooks, edit profile" }));
  await act(async () => fireEvent.click(await view.findByRole("switch", { name: "Chat" })));
  return view;
}

test("a switch bb refuses says why in the manager's thread, where its editor stays open", async () => {
  const view = await switching(() => {
    throw new Error("A manager on pi can't have a chat yet: chats run in front of Claude Code and Codex managers.");
  });

  assert.equal((await view.findByRole("alert")).textContent, "Could not turn the chat on: A manager on pi can't have a chat yet: chats run in front of Claude Code and Codex managers.");
  assert.equal(view.getByRole("switch", { name: "Chat" }).getAttribute("aria-checked"), "false");
  assert.deepEqual(view.navigateCalls, []);
});

test("a switch that moves the manager to its chat opens the chat, though its editor leaves the thread it was pressed in", async () => {
  const view = await switching(() => {});

  await waitFor(() => assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_chat" }]));
  await waitFor(() => assert.equal(view.queryByRole("switch"), null, "the editor is the chat's now"));
});

test("a switch on refused as bb can't spawn the chat says why, and once bb recovers a tick leaves the manager in its own thread, the switch off", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  kit.spawns.answer = "refused";
  const rpc = {
    // As server.ts answers the read.
    coordinators: () => ({ coordinators: kit.store.coordinators(), notStarted: kit.store.notStarted() }),
    setChat: (input: unknown) => kit.rpc.setChat(contract.setChat.input.parse(input)),
  };
  const view = renderSlot({ component: ContextRow }, { threadId: workThreadId }, { experimental_rpcContract: contract, rpc, sidebarThreads: { status: "ready", threads: [sidebarThread(workThreadId, "Webhooks")], projects: [PROJECT] } });
  fireEvent.click(await view.findByRole("button", { name: "Webhooks, edit profile" }));
  await act(async () => fireEvent.click(await view.findByRole("switch", { name: "Chat" })));

  assert.match((await view.findByRole("alert")).textContent ?? "", /^Could not turn the chat on: .*Invalid environment/);

  kit.spawns.answer = "thread";
  await kit.tick();
  await act(async () => view.experimental_invalidateRpc([COORDINATORS_TAG]));
  assert.equal(view.getByRole("switch", { name: "Chat" }).getAttribute("aria-checked"), "false");
  assert.equal(kit.store.chatOf(coordinatorId), null);
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, workThreadId);
  assert.equal(kit.thread(workThreadId).visibility, "visible");
  assert.deepEqual(view.navigateCalls, []);
});
