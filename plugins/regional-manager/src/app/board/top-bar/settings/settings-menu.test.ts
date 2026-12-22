import "../../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { coordinatorContract, settingsTag, type Settings } from "../../../../contract.ts";
import { coordinatorIdSchema } from "../../../../model/role.ts";
import { PROJECT, sidebarThread } from "../../../test-sidebar.ts";

// The Board's Settings as bb mounts the Board: the gear beside the verification chip, the menu it
// opens with Compaction and its value, the submenu of presets, and each choice saving through
// setCompactAt, which the server answers by marking the threshold's read stale, as the plugin's
// server does.

// why: jsdom has none; the rows measure their titles, and the menus' placement watches their size.
Object.assign(globalThis, {
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});

const { Board } = await import("../../board.tsx");

const COORDINATOR = coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");
const MANAGER = { id: COORDINATOR, threadId: "thr_manager", workThreadId: "thr_manager", projectId: PROJECT.id, description: null, avatar: { kind: "blob", shape: "circle", hue: "purple", expression: "neutral" } } as const;
const CODEX_WINDOW = 258_400;

afterEach(cleanup);

type Server = {
  /** What a save does: stores the value and marks the read stale (the default), or what the test makes it. */
  save?(store: () => Promise<void>): Promise<void>;
  /** What a read answers: the stored settings (the default), or what the test makes it. */
  read?(stored: Settings): Settings;
  /** What showing or hiding the empty statuses does: stores it and marks the read stale (the default), or what the test makes it. */
  toggle?(store: () => Promise<void>): Promise<void>;
};

/** The Board on a manager whose model's window is `window`, with `compactAt` stored and empty statuses hidden; each setCompactAt in `saves`, each setShowEmptyStatuses in `toggles`, each settings read counted in `reads`. */
async function mount(threshold: Pick<Settings, "compactAt" | "modelContextWindow">, server: Server = {}) {
  let stored: Settings = { ...threshold, showEmptyStatuses: false };
  const saves: Settings["compactAt"][] = [];
  const toggles: boolean[] = [];
  const toggling: Promise<unknown>[] = [];
  let reads = 0;
  const view = renderSlot({ component: Board }, { coordinatorId: COORDINATOR }, {
    experimental_rpcContract: coordinatorContract,
    rpc: {
      board: () => ({ verify: true, ownEdits: null, prUnavailable: null, decisions: [], issues: [] }),
      setShowEmptyStatuses: async (input: unknown) => {
        const { show } = coordinatorContract.setShowEmptyStatuses.input.parse(input);
        toggles.push(show);
        const saved = (server.toggle ?? ((store) => store()))(async () => {
          stored = { ...stored, showEmptyStatuses: show };
          await view.experimental_invalidateRpc([settingsTag(COORDINATOR)]);
        });
        toggling.push(saved.catch(() => {}));
        await saved;
        return {};
      },
      settings: () => {
        reads += 1;
        return (server.read ?? ((current) => current))(stored);
      },
      setCompactAt: async (input: unknown) => {
        const { compactAt } = coordinatorContract.setCompactAt.input.parse(input);
        saves.push(compactAt);
        await (server.save ?? ((store) => store()))(async () => {
          stored = { ...stored, compactAt };
          await view.experimental_invalidateRpc([settingsTag(COORDINATOR)]);
        });
        return {};
      },
      coordinators: () => ({ coordinators: [MANAGER], notStarted: [] }),
    },
    sidebarThreads: { status: "ready", threads: [sidebarThread(MANAGER.threadId, "Webhook retries")], projects: [PROJECT] },
  });
  const gear = await view.findByRole("button", { name: "Settings" });
  /** Waits for every setShowEmptyStatuses so far to land or fail, so none outlives its test. */
  const toggled = async () => void (await Promise.all(toggling));
  return { view, gear, saves, toggles, toggled, reads: () => reads };
}

/** Opens the Settings menu from its gear, as a key press does, and waits for Compaction to show its value. */
async function openSettings(gear: HTMLElement, value: RegExp | string) {
  await act(async () => fireEvent.keyDown(gear, { key: "Enter" }));
  const entry = await waitFor(() => {
    const item = document.querySelector<HTMLElement>("[role=menu][aria-label=Settings] [role=menuitem]");
    assert.match(item?.textContent ?? "", typeof value === "string" ? new RegExp(`^Compaction${escape(value)}$`) : value);
    return item ?? assert.fail();
  });
  return entry;
}

/** Opens Compaction's submenu with ArrowRight, as bb's submenus open from the keyboard. */
async function openCompaction(entry: HTMLElement) {
  await act(async () => fireEvent.keyDown(entry, { key: "ArrowRight" }));
  return await waitFor(() => document.querySelector<HTMLElement>("[role=menu][aria-label=Compaction]") ?? assert.fail("the submenu is open"));
}

/** Each row of the submenu: what it reads and whether it is checked. */
const rows = (submenu: HTMLElement) =>
  Array.from(submenu.querySelectorAll<HTMLElement>("[role=menuitemradio]"), (row) => ({
    row: row.querySelector(".rmi-settings-label")?.textContent,
    tokens: row.querySelector(".rmi-settings-value")?.textContent,
    checked: row.getAttribute("aria-checked") === "true",
  }));

const row = (submenu: HTMLElement, label: string) => Array.from(submenu.querySelectorAll<HTMLElement>("[role=menuitemradio]")).find((item) => item.querySelector(".rmi-settings-label")?.textContent === label) ?? assert.fail(`a row ${label}`);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const menuOpen = () => document.querySelector("[role=menu][aria-label=Settings]") !== null;

test("the gear sits after the verification chip; the Board reads the settings as it opens and the menu again as it opens, and Compaction names the default and opens its presets, each with its tokens, then Custom…", async () => {
  const { view, gear, reads } = await mount({ compactAt: null, modelContextWindow: CODEX_WINDOW });
  const chip = view.getByRole("button", { name: /^Verification on\./ });
  assert.equal(chip.compareDocumentPosition(gear) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING, "the gear follows the chip");
  const atOpen = reads();
  assert.ok(atOpen >= 1, "read as the Board opened");

  const entry = await openSettings(gear, "Default (40%)");
  await waitFor(() => assert.equal(reads(), atOpen + 1, "read again as the menu opened"));
  const submenu = await openCompaction(entry);
  assert.match(submenu.textContent ?? "", /^Compact context at/);
  assert.doesNotMatch(submenu.textContent ?? "", /window unknown/);
  assert.deepEqual(rows(submenu), [
    { row: "20%", tokens: "52k", checked: false },
    { row: "30%", tokens: "78k", checked: false },
    { row: "Default (40%)", tokens: "103k", checked: true },
    { row: "50%", tokens: "129k", checked: false },
    { row: "60%", tokens: "155k", checked: false },
    { row: "75%", tokens: "194k", checked: false },
    { row: "Custom…", tokens: "", checked: false },
  ]);

  await act(async () => fireEvent.keyDown(submenu, { key: "Escape" }));
  await act(async () => fireEvent.keyDown(document.activeElement ?? gear, { key: "Escape" }));
  await waitFor(() => assert.equal(menuOpen(), false));
  await openSettings(gear, "Default (40%)");
  await waitFor(() => assert.equal(reads(), atOpen + 2, "read again as it opened again"));
});

test("picking 30% saves it and closes the menu, which names 30% when it opens again; Default sets null", async () => {
  const { gear, saves } = await mount({ compactAt: null, modelContextWindow: CODEX_WINDOW });
  await act(async () => fireEvent.click(row(await openCompaction(await openSettings(gear, "Default (40%)")), "30%")));
  await waitFor(() => assert.equal(menuOpen(), false, "the menu closes"));
  assert.deepEqual(saves, [{ kind: "percent", percent: 30 }]);

  const entry = await openSettings(gear, "30%");
  const submenu = await openCompaction(entry);
  assert.equal(row(submenu, "30%").getAttribute("aria-checked"), "true");

  await act(async () => fireEvent.click(row(submenu, "Default (40%)")));
  assert.deepEqual(saves, [{ kind: "percent", percent: 30 }, null]);
  await openSettings(gear, "Default (40%)");
});

test("Custom… turns into a field: a value out of bounds says why and saves nothing, Escape backs out with the submenu open, and Enter on 55 saves 55%", async () => {
  const { gear, saves } = await mount({ compactAt: null, modelContextWindow: CODEX_WINDOW });
  const submenu = await openCompaction(await openSettings(gear, "Default (40%)"));
  const field = async () => {
    await act(async () => fireEvent.click(row(submenu, "Custom…")));
    return await waitFor(() => submenu.querySelector<HTMLInputElement>("input") ?? assert.fail("the field"));
  };

  let input = await field();
  assert.equal(document.activeElement, input, "the field takes focus");
  fireEvent.change(input, { target: { value: "5" } });
  fireEvent.keyDown(input, { key: "Enter" });
  assert.equal(submenu.querySelector("[role=alert]")?.textContent, "5% can't be set: compact at 10% to 90% of the context window.");
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.deepEqual(saves, []);

  await act(async () => fireEvent.keyDown(input, { key: "Escape" }));
  assert.equal(submenu.querySelector("input"), null, "back to the Custom row");
  assert.ok(document.querySelector("[role=menu][aria-label=Compaction]"), "with the submenu still open");
  assert.equal(document.activeElement, row(submenu, "Custom…"));

  input = await field();
  fireEvent.change(input, { target: { value: "55" } });
  await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
  assert.deepEqual(saves, [{ kind: "percent", percent: 55 }]);
  await waitFor(() => assert.equal(menuOpen(), false, "Enter sets it and closes the menu"));
  const custom = await openCompaction(await openSettings(gear, "55%"));
  assert.deepEqual(rows(custom).at(-1), { row: "Custom (55%)", tokens: "142k", checked: true });
});

test("confirming Custom unedited sets the exact value it holds: 258,400 tokens stay 258,400 and keep their warning", async () => {
  const { gear, saves } = await mount({ compactAt: { kind: "tokens", tokens: CODEX_WINDOW }, modelContextWindow: CODEX_WINDOW });
  const submenu = await openCompaction(await openSettings(gear, "258k"));
  await act(async () => fireEvent.click(row(submenu, "Custom (258k)")));
  const input = await waitFor(() => submenu.querySelector<HTMLInputElement>("input") ?? assert.fail("the field"));
  assert.equal(input.value, "258.4k");
  await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
  assert.deepEqual(saves, [{ kind: "tokens", tokens: CODEX_WINDOW }]);
  const entry = await openSettings(gear, "258k");
  assert.ok(entry.querySelector(".rmi-settings-value[data-warn]"), "still past the window");
});

test("tokens at or past the window warn on the Compaction entry and in its submenu; below the window nothing does", async () => {
  const { gear } = await mount({ compactAt: { kind: "tokens", tokens: 300_000 }, modelContextWindow: CODEX_WINDOW });
  const entry = await openSettings(gear, "300k");
  assert.ok(entry.querySelector(".rmi-settings-value[data-warn]"), "the entry's value in the warning tone");
  const submenu = await openCompaction(entry);
  assert.match(submenu.textContent ?? "", /300k is at or past this model's 258k context window, so the manager would never compact\./);
  assert.deepEqual(rows(submenu).at(-1), { row: "Custom (300k)", tokens: "116%", checked: true });

  cleanup();
  const below = await mount({ compactAt: { kind: "tokens", tokens: 200_000 }, modelContextWindow: CODEX_WINDOW });
  const quiet = await openSettings(below.gear, "200k");
  assert.equal(quiet.querySelector("[data-warn]"), null);
  assert.doesNotMatch((await openCompaction(quiet)).textContent ?? "", /at or past/);
});

test("with the window unknown, the title says so and the rows read in tokens; picking 300k saves tokens", async () => {
  const { gear, saves } = await mount({ compactAt: null, modelContextWindow: null });
  const submenu = await openCompaction(await openSettings(gear, "Default (400k)"));
  assert.match(submenu.querySelector(".rmi-settings-title")?.textContent ?? "", /^Compact context atwindow unknown$/);
  assert.deepEqual(
    rows(submenu).map(({ row: label }) => label),
    ["200k", "300k", "Default (400k)", "500k", "600k", "750k", "Custom…"],
  );
  await act(async () => fireEvent.click(row(submenu, "300k")));
  assert.deepEqual(saves, [{ kind: "tokens", tokens: 300_000 }]);
});

test("a save that fails says why under the bar once the menu closed, and in the menu when it opens; picking again retries, and it saves", async () => {
  let fails = true;
  const { view, gear, saves } = await mount({ compactAt: null, modelContextWindow: CODEX_WINDOW }, { save: (store) => (fails ? Promise.reject(new Error("bb is restarting")) : store()) });
  await act(async () => fireEvent.click(row(await openCompaction(await openSettings(gear, "Default (40%)")), "60%")));
  const alert = await view.findByRole("alert");
  assert.equal(alert.textContent, "Couldn't set compaction to 60%: bb is restarting");
  assert.equal(alert.closest("[role=menu]"), null, "under the bar, with the menu closed");

  const entry = await openSettings(gear, "Default (40%)");
  assert.equal(view.getAllByRole("alert").length, 1, "in the menu instead, not twice");
  assert.ok(view.getByRole("alert").closest("[role=menu]"));

  fails = false;
  await act(async () => fireEvent.click(row(await openCompaction(entry), "60%")));
  await openSettings(gear, "60%");
  assert.equal(view.queryByRole("alert"), null, "the failure goes once a save lands");
  assert.deepEqual(saves, [
    { kind: "percent", percent: 60 },
    { kind: "percent", percent: 60 },
  ]);
});

test("a read that fails says why in the submenu with Retry, which reads again and shows the presets", async () => {
  let fails = true;
  const { gear, reads } = await mount(
    { compactAt: null, modelContextWindow: CODEX_WINDOW },
    {
      read: (stored) => {
        if (fails) throw new Error("bb is restarting");
        return stored;
      },
    },
  );
  const entry = await openSettings(gear, /^Compaction$/);
  const submenu = await openCompaction(entry);
  await waitFor(() => assert.match(submenu.querySelector("[role=alert]")?.textContent ?? "", /^Couldn't read the threshold: .*bb is restarting/));

  fails = false;
  const before = reads();
  const retry = Array.from(submenu.querySelectorAll<HTMLElement>("[role=menuitem]")).find((item) => item.textContent === "Retry") ?? assert.fail("Retry");
  await act(async () => fireEvent.click(retry));
  await waitFor(() => assert.equal(rows(submenu).length, 7));
  assert.ok(reads() > before);
});

/** Show empty statuses in the open Settings menu, a checkbox. */
const showEmpty = () => document.querySelector<HTMLElement>("[role=menu][aria-label=Settings] [role=menuitemcheckbox]") ?? assert.fail("Show empty statuses");

/** The Board's lane headers, as they read. */
const lanes = () => Array.from(document.querySelectorAll("h2"), (heading) => heading.textContent);

test("Show empty statuses starts off; picking it closes the menu and shows every status at once, before the save lands; it reads checked when the menu opens again, and picking it again hides them", async () => {
  let land = (): void => assert.fail("no save held");
  const held = new Promise<void>((resolve) => (land = resolve));
  let holds = true;
  const { gear, toggles, toggled } = await mount({ compactAt: null, modelContextWindow: CODEX_WINDOW }, { toggle: async (store) => (holds ? held.then(store) : store()) });
  await openSettings(gear, "Default (40%)");
  assert.equal(showEmpty().textContent, "Show empty statuses");
  assert.equal(showEmpty().getAttribute("aria-checked"), "false");
  assert.deepEqual(lanes(), [], "no issue, so no status shows");

  await act(async () => fireEvent.click(showEmpty()));
  assert.deepEqual(toggles, [true]);
  assert.deepEqual(lanes(), EVERY_LANE, "shown while the save is still held");
  await waitFor(() => assert.equal(menuOpen(), false, "the menu closes"));
  holds = false;
  land();
  await waitFor(() => assert.deepEqual(lanes(), EVERY_LANE, "and still once it lands"));

  await openSettings(gear, "Default (40%)");
  assert.equal(showEmpty().getAttribute("aria-checked"), "true");
  await act(async () => fireEvent.click(showEmpty()));
  assert.deepEqual(toggles, [true, false]);
  assert.deepEqual(lanes(), []);
  await toggled();
  await waitFor(() => assert.deepEqual(lanes(), []));
});

const EVERY_LANE = ["Needs you0", "In review0", "Verifying0", "Reviewing0", "In progress0", "Todo0", "Backlog0", "Done0", "Canceled0"];

test("showing empty statuses that fails to save says why under the bar, and the Board goes back as it was", async () => {
  const { view, gear, toggled } = await mount({ compactAt: null, modelContextWindow: CODEX_WINDOW }, { toggle: () => Promise.reject(new Error("bb is restarting")) });
  await openSettings(gear, "Default (40%)");
  await act(async () => fireEvent.click(showEmpty()));
  const alert = await view.findByRole("alert");
  assert.equal(alert.textContent, "Couldn't show empty statuses: bb is restarting");
  assert.equal(alert.closest("[role=menu]"), null, "under the bar, with the menu closed");
  await toggled();
  await waitFor(() => assert.deepEqual(lanes(), [], "the prediction is taken back"));
  await openSettings(gear, "Default (40%)");
  assert.equal(showEmpty().getAttribute("aria-checked"), "false");
});
