import "../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { coordinatorContract as contract } from "../../contract.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";

const scrolls: { card: string; options: ScrollIntoViewOptions | boolean | undefined }[] = [];
Element.prototype.scrollIntoView = function (this: Element, options) {
  scrolls.push({ card: this.querySelector(".rmi-memory-card-file")?.textContent ?? "", options });
};

const { MemorySection } = await import("./memory-section.tsx");

const COORDINATOR = coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");

afterEach(() => {
  scrolls.length = 0;
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

function server() {
  const reads: string[] = [];
  const rpc = {
    memoryList: () => ({
      files: [
        { file: "NOTES.md", preview: "# Working plan\n\nInventory the endpoints, then retire cron.\n", modifiedAt: 1_000 },
        { file: "reports/i3.md", preview: "# Outcome\n\nPrepared the exploration checklist.\n", modifiedAt: 2_000 },
      ],
    }),
    memoryRead: (input: unknown) => {
      reads.push(contract.memoryRead.input.parse(input).file);
      return { text: { content: "# Working plan\n", version: "v1" }, revision: 1 };
    },
  };
  return { rpc, reads };
}

function mount(rpc: ReturnType<typeof server>["rpc"], coordinatorId: CoordinatorId = COORDINATOR) {
  return renderSlot({ component: MemorySection }, { coordinatorId }, { experimental_rpcContract: contract, rpc });
}

test("each file is a card previewing its text, named under it, a file in a subfolder with its folder, all from the one list read; opening one and going back keeps focus", async () => {
  const { rpc, reads } = server();
  const view = mount(rpc);

  const notes = await view.findByRole("button", { name: "NOTES.md" });
  assert.match((await within(notes).findByTestId("bb-markdown")).textContent ?? "", /^# Working plan\n\nInventory the endpoints, then retire cron\.\n$/);

  const report = view.getByRole("button", { name: /^i3\.md\s*in\s*reports$/ });
  assert.match((await within(report).findByTestId("bb-markdown")).textContent ?? "", /^# Outcome\n\nPrepared the exploration checklist\.\n$/);
  assert.deepEqual(reads, [], "no card reads its file");

  fireEvent.click(report);
  assert.ok(await view.findByRole("button", { name: "Edit" }));
  assert.deepEqual(reads, ["reports/i3.md"], "the opened file is read whole");
  assert.equal(document.activeElement, view.getByRole("button", { name: "All files" }), "focus lands on the way back, not the page");
  fireEvent.click(view.getByRole("button", { name: "All files" }));
  assert.equal(document.activeElement, view.getByRole("button", { name: /^i3\.md\s*in\s*reports$/ }), "and back on the file's card");
});

test("the header folds Memory, hiding its files, and it is still folded when mounted again, until it is unfolded", async () => {
  const { rpc } = server();
  const view = mount(rpc);
  const header = await view.findByRole("button", { name: /^Memory\s*2/ });
  assert.equal(header.getAttribute("aria-expanded"), "true");
  assert.ok(view.getByRole("button", { name: /^NOTES\.md/ }));

  fireEvent.click(header);
  assert.equal(header.getAttribute("aria-expanded"), "false");
  assert.equal(view.queryByRole("button", { name: /^NOTES\.md/ }), null, "folded, no file shows");
  cleanup();

  assert.equal(await expanded(mount(rpc, coordinatorIdSchema.parse("0d3b8f5e-1c2a-4e6f-8a9b-7c5d3e1f2a40"))), "true", "another regional manager's Memory is open");
  cleanup();

  const again = mount(rpc);
  assert.equal(await expanded(again), "false", "still folded");
  assert.equal(again.queryByRole("button", { name: /^NOTES\.md/ }), null);
  fireEvent.click(again.getByRole("button", { name: /^Memory/ }));
  assert.ok(again.getByRole("button", { name: /^NOTES\.md/ }));
  cleanup();

  assert.equal(await expanded(mount(rpc)), "true", "unfolded, it stays open");
});

test("a card that takes focus, as Tab gives it, scrolls wholly into the row and the board's view", async () => {
  const { rpc } = server();
  const view = mount(rpc);
  const report = await view.findByRole("button", { name: /^i3\.md\s*in\s*reports$/ });
  assert.deepEqual(scrolls, []);

  act(() => report.focus());
  assert.deepEqual(scrolls, [{ card: "i3.md", options: { block: "nearest", inline: "nearest" } }]);
});

test("a card renders its preview once it comes near the strip's view, not before, and keeps it once the strip scrolls on", async () => {
  const strip = stripView();
  try {
    strip.near("NOTES.md");
    const view = mount(server().rpc);
    const notes = await view.findByRole("button", { name: "NOTES.md" });
    assert.match((await within(notes).findByTestId("bb-markdown")).textContent ?? "", /^# Working plan/);
    const report = view.getByRole("button", { name: /^i3\.md\s*in\s*reports$/ });
    assert.ok(within(report).queryByTestId("bb-markdown") === null, "a card away from the view renders no preview");

    strip.near("i3.md");
    assert.match((await within(report).findByTestId("bb-markdown")).textContent ?? "", /^# Outcome/);
    assert.ok(within(notes).queryByTestId("bb-markdown") !== null, "a card that scrolled away keeps its preview");
  } finally {
    strip.restore();
  }
});

type Watch = { target: Element; root: Element | null; notify(entries: Pick<IntersectionObserverEntry, "target" | "isIntersecting">[]): void };

function stripView() {
  const original = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
  const watches = new Set<Watch>();
  let shown = new Set<string>();
  const isNear = ({ target, root }: Watch) => root !== null && root.contains(target) && shown.has(target.closest(".rmi-memory-card")?.querySelector(".rmi-memory-card-file")?.textContent ?? "");
  Object.assign(globalThis, {
    IntersectionObserver: class {
      #root: Element | null;
      #notify: Watch["notify"];
      #mine = new Set<Watch>();
      constructor(notify: Watch["notify"], { root = null }: { root?: Element | null } = {}) {
        this.#notify = notify;
        this.#root = root;
      }
      observe(target: Element) {
        const watch = { target, root: this.#root, notify: this.#notify };
        this.#mine.add(watch);
        watches.add(watch);
        setTimeout(() => watches.has(watch) && watch.notify([{ target, isIntersecting: isNear(watch) }]));
      }
      disconnect() {
        for (const watch of this.#mine) watches.delete(watch);
        this.#mine.clear();
      }
    },
  });
  return {
    near(...cards: string[]) {
      const before = new Map([...watches].map((watch) => [watch, isNear(watch)]));
      shown = new Set(cards);
      act(() => {
        for (const watch of watches) if (isNear(watch) !== before.get(watch)) watch.notify([{ target: watch.target, isIntersecting: isNear(watch) }]);
      });
    },
    restore() {
      if (original !== undefined) Object.defineProperty(globalThis, "IntersectionObserver", original);
    },
  };
}

async function expanded(view: ReturnType<typeof mount>): Promise<string | null> {
  return (await view.findByRole("button", { name: /^Memory/ })).getAttribute("aria-expanded");
}
