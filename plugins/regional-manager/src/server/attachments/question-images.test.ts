import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentIdSchema, attachmentUrl } from "../../model/attachment.ts";
import { decisionIdSchema } from "../../model/decision.ts";
import { coordinating, ISSUE, isRefusal, LOCAL_HOST, settled, textOf, threadIn } from "../test-harness.ts";

// A question's images: written into its context and options' details as Markdown, ![alt](path), and
// copied in by crew_ask_user as it asks, each pointed at its copy with its file's name as its title,
// so the stored question holds no local path and shows as asked once the file is gone. Any image it
// can't take refuses the whole question, naming the image, and stores nothing.

const QUESTION = "Which verification switch should I build?";
const MB = 1024 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

/** A manager with WEB-1 filed, and its thread storage, where a test saves the images it shows. */
async function asking() {
  const started = await coordinating({ verify: false });
  await started.kit.call("issue_create", { ...ISSUE, status: "backlog" }, started.threadId);
  const storage = `/storage/${started.threadId}`;
  const save = (name: string, bytes: Buffer = PNG) => {
    started.kit.hostFiles.set(`${LOCAL_HOST}:${storage}/${name}`, bytes);
    return `${storage}/${name}`;
  };
  const ask = (input: object) => started.kit.call("crew_ask_user", { question: QUESTION, issue: "WEB-1", ...input }, started.threadId);
  return { ...started, storage, save, ask };
}

/** Each image a stored text points at its copy, in order: its alt, the copy's id and the title, its file's name. */
function keptIn(text: string) {
  return [...text.matchAll(/!\[([^\]]*)\]\(\/api\/v1\/plugins\/regional-manager\/http\/attachment\?manager=[^&]+&id=([^ ]+) "([^"]+)"\)/g)].map(([, alt, id, name]) => ({ alt, id: attachmentIdSchema.parse(id), name }));
}

test("crew_ask_user copies in each image its context and details show, a PNG, JPEG, WebP or GIF of up to 10 MB, and points it at its copy, its file's name as its title, so nothing stored holds a local path", async () => {
  const { kit, coordinatorId, ask, save } = await asking();
  const board = save("board.png");
  const on = save("quiet-on.jpg", Buffer.concat([PNG, Buffer.from("jpeg")]));
  const off = save("quiet-off.webp", Buffer.concat([PNG, Buffer.from("webp")]));
  const chip = save("chip.gif", Buffer.alloc(10 * MB, 1));
  const context = `Where it stands:\n\n![The board today](${board})`;
  const quiet = `On, the row reads quietly:\n\n![Quiet row, on](${on})\n\nOff, it says why:\n\n![Quiet row, off](${off})\n\nThe same board: ![The board today](${board})`;

  const result = await ask({ context, options: [{ label: "Quiet row", details: quiet }, { label: "Status chip", details: `![Status chip](${chip})` }, { label: "Revise again" }, "Hold"] });
  assert.match(textOf(result), /^Asked the user d1/);

  const [decision] = kit.store.decisions(coordinatorId);
  assert.ok(decision !== undefined);
  const stored = [decision.context ?? "", ...decision.options.map(({ details }) => details ?? "")].join("\n");
  assert.doesNotMatch(stored, /\/storage\//, "no local path stays in what is stored");
  const images = [decision.context ?? "", decision.options[0]?.details ?? "", decision.options[1]?.details ?? ""].map(keptIn);
  assert.deepEqual(
    images.map((each) => each.map(({ alt, name }) => [alt, name])),
    [
      [["The board today", "board.png"]],
      [
        ["Quiet row, on", "quiet-on.jpg"],
        ["Quiet row, off", "quiet-off.webp"],
        ["The board today", "board.png"],
      ],
      [["Status chip", "chip.gif"]],
    ],
  );
  const image = (text: number, at: number) => images[text]?.[at] ?? assert.fail(`no image ${at} in text ${text}`);
  const [inContext, first, again, gif] = [image(0, 0), image(1, 0), image(1, 2), image(2, 0)];
  assert.equal(decision.context, `Where it stands:\n\n![The board today](${attachmentUrl(coordinatorId, inContext.id)} "board.png")`, "only the image's source changes");
  assert.equal(again.id, inContext.id, "one file shown twice is copied once");
  assert.deepEqual(
    decision.options.slice(2).map(({ details }) => details),
    [null, null],
    "a label alone, as an object or a string, has nothing to open",
  );

  kit.hostFiles.clear();
  const files = [inContext, first, gif].map(({ id }) => kit.store.attachmentFile(coordinatorId, id));
  assert.deepEqual(
    files.map((file) => file && { name: file.name, type: file.type, size: file.bytes.byteLength }),
    [
      { name: "board.png", type: "image/png", size: PNG.byteLength },
      { name: "quiet-on.jpg", type: "image/jpeg", size: PNG.byteLength + 4 },
      { name: "chip.gif", type: "image/gif", size: 10 * MB },
    ],
    "the copies stay once the files are gone",
  );
});

test("answered, issue_read and the next agent's brief name each image in the context and the chosen option's details by its alt text and file name, never a URL; catch-up its label alone", async () => {
  const { kit, threadId, coordinatorId, ask, save } = await asking();
  const board = save("board.png");
  const on = save("quiet-on.png");
  await ask({ context: `Where it stands:\n\n![The board today](${board})`, options: [{ label: "Quiet row", details: `Quiet:\n\n![Quiet row, on](${on})` }, "Hold"] });
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decisionIdSchema.parse("d1"), answer: "Quiet row" });
  await settled();

  const read = textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId));
  assert.ok(read.includes("Where it stands:\n  \n  [Image: The board today (board.png)]"), read);
  assert.ok(read.includes('The details of the option they chose, "Quiet row":\n  \n  Quiet:\n  \n  [Image: Quiet row, on (quiet-on.png)]'), read);
  assert.doesNotMatch(read, /\/api\/v1|\/storage\//);
  assert.doesNotMatch(textOf(await kit.call("crew_catch_up", {}, threadId)), /Image|board\.png/, "catch-up gives the answer's label alone");
  const prompt = kit.thread(threadIn(textOf(await kit.call("agent_start", { issue: "WEB-1" }, threadId)))).spawnedWith.prompt ?? assert.fail("spawned without a prompt");
  assert.ok(prompt.includes("[Image: Quiet row, on (quiet-on.png)]") && !prompt.includes("/api/v1"), prompt);
});

test("an image the plugin can't take refuses the whole question, naming the image and why, and asks nothing: a missing file, another type, one past 10 MB, a web address, a data: URI, a reference, or a seventh image", async () => {
  const { kit, coordinatorId, ask, save, storage } = await asking();
  const fine = save("fine.png");
  const svg = save("mock.svg");
  const big = save("big.png", Buffer.alloc(10 * MB + 1, 1));
  const refused = async (input: object, ...patterns: RegExp[]) => {
    const result = await ask(input);
    assert.ok(isRefusal(result), textOf(result));
    assert.match(textOf(result), /^crew_ask_user is refused and nothing was asked: an image in it can't be shown\.\n/);
    for (const pattern of patterns) assert.match(textOf(result), pattern);
  };

  await refused({ context: `![Fine](${fine})\n\n![Gone](${storage}/gone.png)` }, new RegExp(`- ${storage}/gone.png: it couldn't be read \\(HTTP 404: No such file`));
  await refused({ options: [{ label: "SVG", details: `![Mock](${svg})` }] }, new RegExp(`- ${storage}/mock.svg: it isn't a PNG, JPEG, WebP or GIF`));
  await refused({ options: [{ label: "Big", details: `![Big](${big})` }] }, new RegExp(`- ${storage}/big.png: it is over the 10 MB cap for one file`));
  await refused({ context: "![Remote](https://example.com/shot.png)" }, /- !\[Remote\]\(https:\/\/example\.com\/shot\.png\): it is a web address/);
  await refused({ context: "![Inline](data:image/png;base64,iVBORw0KGgo=)" }, /- !\[Inline\]\(data:image\/png;base64,iVBORw0KGgo=\): it is a data: URI/);
  await refused({ context: `![Ref][shot]\n\n[shot]: ${fine}` }, /- !\[Ref\]\[…\]: give its path inline, as !\[alt\]\(path\), not by a reference\./);
  await refused({ context: Array.from({ length: 4 }, (_, i) => `![${i}](${fine})`).join("\n\n"), options: [{ label: "Two", details: `![a](${fine}) ![b](${fine})` }, { label: "One", details: `![c](${fine})` }] }, /The limit is 6 images in one question, in its context and options' details together; this has 7\./);
  await refused({ options: [{ label: "Long", details: `${"x".repeat(2_960)}\n\n![s](${save("s.png")})` }] }, /With its images pointed at their copies, which run longer than their paths: The limit for an option's details is 3,000 characters; this is 3,\d\d\d\. Shorten it\./);
  assert.deepEqual(kit.store.decisions(coordinatorId), [], "nothing was asked");

  assert.match(textOf(await ask({ context: Array.from({ length: 6 }, (_, i) => `![${i}](${fine})`).join("\n\n"), options: ["Yes", { label: "No" }] })), /^Asked the user d1/, "six images, and options as labels alone, are taken");
});
