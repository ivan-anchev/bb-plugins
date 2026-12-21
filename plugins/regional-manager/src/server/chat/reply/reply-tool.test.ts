import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { idsOfDirective } from "../../../model/chat/note.ts";
import { coordinating, isRefusal, LOCAL_HOST, settled, textOf } from "../../test-harness.ts";
import { asShown } from "../fake-desk.ts";

// crew_reply takes a note the manager writes whole: a summary of one paragraph the chat shows as the
// message, at most 300 characters as a reader sees them, led by its result, since a push shows only the first 180; at most one picture, shown open; and details,
// folded under a Details row. What won't show as written is refused with what to move where, and
// nothing reaches the chat; the manager sends it again, fixed, in the same turn. Called as bb calls a
// plugin tool: with the calling thread, its project and an abort signal, and nothing else.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

/** A Claude Code manager with its chat on, reading the user's question; the chat's messages after its first. */
async function asked() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Can BBP-14 ship today?", mentions: [] }]);
  await settled();
  const reply = (note: object) => kit.call("crew_reply", note, workThreadId);
  const messages = () => kit.desks.turns(chatThreadId).slice(1).flatMap((turn) => turn.messages.map(({ text }) => asShown(text)));
  /** The note the chat's last message names, as its Details row reads it. */
  const opened = async () => {
    const directive = /::rm-notes\{ids="([^"]+)"\}/.exec(messages().at(-1) ?? "")?.[1];
    const read = await kit.rpc.chatNotes({ ids: idsOfDirective(directive) });
    return read?.message.kind === "note" ? read.message.note : assert.fail("the last message is no one note");
  };
  /** Saves `name` in the work thread's storage, as the manager would before naming it. */
  const save = (name: string) => {
    const path = `/storage/${workThreadId}/${name}`;
    kit.hostFiles.set(`${LOCAL_HOST}:${path}`, PNG);
    return path;
  };
  return { kit, workThreadId, coordinatorId, reply, messages, opened, save };
}

test("crew_reply's description and its summary put the result first, since a push and the sidebar show 180 characters, 300 the limit, and ask for no sentence count; it takes no line over the news; now is for what the user must act on or a failure nobody is already fixing, and other news goes out at once, as a row of an unread last message; a manager without a chat is told to write in its thread", async () => {
  const { kit } = await coordinating({ verify: false });
  const tool = kit.tools().find(({ name }) => name === "crew_reply") ?? assert.fail("no crew_reply");
  const properties = z.toJSONSchema(tool.parameters).properties ?? {};
  const parameter = (name: string): string => {
    const property = properties[name];
    return (typeof property === "object" ? property.description : undefined) ?? assert.fail(`no ${name} description`);
  };
  // why characters and no word on sentences: held to a sentence count, a manager joins its clauses with semicolons, and the summary grows.
  for (const [where, text] of Object.entries({ description: tool.description, summary: parameter("summary") })) {
    assert.match(text, /\bthe result and its main caveat, result first: a push and the sidebar show only the first 180 characters\. 300 as shown is the limit\./, where);
    assert.doesNotMatch(text, /about \d+ characters|not the aim/, `${where} sets no aim under the limit`);
    assert.doesNotMatch(text, /sentence/i, `${where} asks for no sentence count, in any form`);
  }
  assert.deepEqual(Object.keys(properties).sort(), ["about", "details", "now", "summary", "visual"]);
  assert.match(
    parameter("now"),
    /true when the user must act, or something failed that nobody is already fixing\. It goes out at once as a message of its own, with a push, unless a message of the user's waits on your answer: then it goes out alone as that answer closes\. Other news goes out at once too: into your last message, in its subject's row or a new one, while that is news the user hasn't read, a now note or a question's line included, with no new push, else as a new message\./,
  );
  assert.match(parameter("about"), /a question you asked on that issue leads its row instead, with your updates under it\./);
  assert.match(tool.description, /Without a chat, the user reads your thread, so write to them there: this call is refused\./);
  assert.doesNotMatch(tool.description, /nobody reads|never see this thread/);
});

const LINK = (key: string) => `[${key}](/plugins/regional-manager/regional-managers/issue/6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10/${key})`;

test("a summary of 301 visible characters is refused with its count, the limit, what leads and the move, and nothing reaches the chat; one of 300 whose source is longer, by a link, is posted", async () => {
  const { reply, messages } = await asked();

  const long = await reply({ summary: "a".repeat(301) });

  assert.ok(isRefusal(long));
  assert.equal(textOf(long), "crew_reply is refused, and nothing was sent:\nsummary shows 301 characters; the chat shows at most 300. Lead with the result: a push and the sidebar show only the first 180 characters. Keep its main caveat, and move the rest into details.");
  assert.deepEqual(messages(), []);

  const summary = `${LINK("BBP-14")} ${"b".repeat(293)}`;
  assert.match(textOf(await reply({ summary })), /^Posted in the user's chat\./, "the refusal's advice works in the same turn");
  assert.deepEqual(messages(), [summary], "a summary alone is the whole message: no Details row");
});

for (const [what, summary] of [
  ["a list", "- BBP-14 ships\n- BBP-15 waits"],
  ["a heading", "## Verdict"],
  ["an image", "Here: ![board](/tmp/board.png)"],
  ["a table", "| issue | ships |\n| - | - |\n| BBP-14 | yes |"],
]) {
  test(`a summary with ${what} is refused, naming where lists, headings, tables and pictures go`, async () => {
    const { reply, messages } = await asked();

    const result = await reply({ summary, details: "More." });

    assert.ok(isRefusal(result));
    assert.match(textOf(result), /summary is one paragraph of plain words, links, bold and code\. Lists, headings, tables, diagrams and pages go in details; a picture goes in visual, or in details\./);
    assert.deepEqual(messages(), []);
  });
}

test("a reply with details shows its summary with the Details row's directive under it; opening it reads the details, the visual, and the work thread they resolve from", async () => {
  const { kit, coordinatorId, workThreadId, reply, messages } = await asked();
  const details = `## Why\n\n| check | state |\n| - | - |\n| CI | green |\n\n\`\`\`mermaid\ngraph TD; a-->b\n\`\`\`\n\n::inline-vis{source="thread-storage" file="visuals/migration.html"}\n\nSee ${LINK("BBP-15")}.`;
  const visual = '::inline-vis{source="thread-storage" file="visuals/chart.html"}';

  assert.match(textOf(await reply({ summary: `Yes: ${LINK("BBP-14")} can ship today, behind the flag.`, details, visual })), /^Posted/);

  const [message] = messages();
  assert.match(message ?? "", /^Yes: \[BBP-14\]\([^)]+\) can ship today, behind the flag\.\n\n::rm-notes\{ids="reply-[0-9a-f-]{36}"\}$/);
  const ids = idsOfDirective(/ids="([^"]+)"/.exec(message ?? "")?.[1]);
  assert.deepEqual(await kit.rpc.chatNotes({ ids }), {
    coordinatorId,
    work: { threadId: workThreadId, projectId: kit.store.coordinator(coordinatorId)?.projectId ?? "", hostId: LOCAL_HOST, storageRootPath: `/storage/${workThreadId}` },
    message: { kind: "note", note: { id: ids[0], visual, details }, news: null },
  }, "an answer is one note, with no time and no subject");
});

test("an image the details or visual name by a local path is copied in and shown from the copy; one the plugin can't take refuses the reply, and nothing is sent", async () => {
  const { reply, messages, opened, save } = await asked();
  const board = save("board.png");

  const missing = await reply({ summary: "The board.", details: "![gone](/storage/nowhere/gone.png)" });
  assert.ok(isRefusal(missing));
  assert.match(textOf(missing), /^crew_reply is refused, and nothing was sent: an image in it can't be shown\.\n- \/storage\/nowhere\/gone\.png: /);
  assert.deepEqual(messages(), []);

  assert.match(textOf(await reply({ summary: "The board.", visual: `![the board](${board})`, details: `Again: ![the board](${board})` })), /^Posted/);
  const note = await opened();
  const copy = /^!\[the board\]\((\/api\/v1\/plugins\/regional-manager\/http\/attachment\?manager=[^ ]+) "board\.png"\)$/;
  assert.match(note?.visual ?? "", copy);
  assert.equal(note?.details, `Again: ${note?.visual}`, "one file, one copy");
  assert.doesNotMatch(JSON.stringify(note), /\/storage\//, "no local path is kept");
});

test("an image bb draws from where it is, a web address, a data: URI or a reference, is kept as written beside a copied local one", async () => {
  const { reply, opened, save } = await asked();
  const board = save("board.png");
  const details = `![web](https://example.com/build.png)\n\n![inline](data:image/png;base64,iVBORw0KGgo=)\n\n![ref][shot]\n\n![local](${board})\n\n[shot]: https://example.com/shot.png`;

  assert.match(textOf(await reply({ summary: "The build.", details })), /^Posted/);

  const kept = (await opened()).details ?? "";
  assert.equal(kept.replace(/!\[local\]\([^)]+\)/, "![local](COPY)"), details.replace(`![local](${board})`, "![local](COPY)"), "only the local image changed");
  assert.match(kept, /!\[local\]\(\/api\/v1\/plugins\/regional-manager\/http\/attachment\?manager=[^ ]+ "board\.png"\)/);
});

test("details are kept exactly as written: an indented code block at their start stays code", async () => {
  const { reply, opened } = await asked();
  const details = "    const ready = true\n    console.log(ready)\n\nThat's all.";

  assert.match(textOf(await reply({ summary: "Code.", details })), /^Posted/);

  assert.equal((await opened()).details, details);
});

test("a visual is kept trimmed, so one indented four spaces draws as the picture it was checked as, not as code", async () => {
  const { reply, opened, save } = await asked();
  const board = save("board.png");

  assert.match(textOf(await reply({ summary: "The board.", visual: `    ![the board](${board})\n` })), /^Posted/);

  assert.match((await opened()).visual ?? "", /^!\[the board\]\(\/api\/v1\/plugins\/regional-manager\/http\/attachment\?manager=[^ ]+ "board\.png"\)$/);
});

test("an image given by a path relative to the work thread's storage is copied in from there; one that isn't there refuses the reply, naming it", async () => {
  const { reply, opened, messages, save } = await asked();
  save("captures/chat-today.png");

  const missing = await reply({ summary: "The chat.", details: "![chat](captures/gone.png)" });
  assert.ok(isRefusal(missing));
  assert.match(textOf(missing), /^crew_reply is refused, and nothing was sent: an image in it can't be shown\.\n- captures\/gone\.png: it couldn't be read/);
  assert.deepEqual(messages(), []);

  assert.match(textOf(await reply({ summary: "The chat.", details: "Today: ![chat](captures/chat-today.png)" })), /^Posted/);
  assert.match((await opened()).details ?? "", /^Today: !\[chat\]\(\/api\/v1\/plugins\/regional-manager\/http\/attachment\?manager=[^ ]+ "chat-today\.png"\)$/);
});

test("a reference image whose definition names a local file is copied in, its definition pointed at the copy; a web reference stays as written", async () => {
  const { reply, opened, save } = await asked();
  const plot = save("plot.png");
  const details = `![plot][p] and ![web][w]\n\n[p]: ${plot}\n[w]: https://example.com/w.png`;

  assert.match(textOf(await reply({ summary: "The plot.", details })), /^Posted/);

  const kept = (await opened()).details ?? "";
  assert.match(kept, /^!\[plot\]\[p\] and !\[web\]\[w\]\n\n\[p\]: \/api\/v1\/plugins\/regional-manager\/http\/attachment\?manager=[^ ]+ "plot\.png"\n\[w\]: https:\/\/example\.com\/w\.png$/);
});

test("empty details or visual are refused, saying to leave them out", async () => {
  const { reply, messages } = await asked();
  await assert.rejects(() => reply({ summary: "Yes.", details: "  \n " }), /details is empty: leave it out, or write it\./);
  assert.deepEqual(messages(), []);
});

test("a second accepted crew_reply in one work turn is refused and posts nothing", async () => {
  const { reply, messages } = await asked();
  await reply({ summary: "Yes.", details: "Because." });

  const second = await reply({ summary: "Also: BBP-15 merged." });

  assert.ok(isRefusal(second));
  assert.match(textOf(second), /you already replied this turn/);
  assert.equal(messages().length, 1);
});

test("a manager with no chat is refused, and told to write in its own thread", async () => {
  const { kit, threadId } = await coordinating({ verify: false });

  const result = await kit.call("crew_reply", { summary: "All green.", details: "More." }, threadId);

  assert.ok(isRefusal(result));
  assert.match(textOf(result), /you have no chat, so the user reads you in this thread/);
});

test("chatNotes answers nothing for an id no note has", async () => {
  const { kit } = await asked();
  assert.equal(await kit.rpc.chatNotes({ ids: idsOfDirective("reply-00000000-0000-4000-8000-000000000000") }), null);
});
