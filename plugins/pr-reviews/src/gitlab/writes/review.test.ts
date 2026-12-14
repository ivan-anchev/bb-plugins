import assert from "node:assert/strict";
import { test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { ReviewSubmission } from "../../comments/review-schema.ts";
import { repoSchema } from "../../forge/repo.ts";
import { answerFrom, failed, gatewayFailed, gitlab, glabFailed, HEAD, P, read, requests, timedOut, write, type Draft, type GitLab } from "./test-glab.ts";

// The reader's GitLab review, submitted and discarded through a fake glab that keeps their drafts
// (test-glab.ts): every write acts on the drafts the page showed, and what GitLab did is read back.
const { forgeFor } = await import("../../forge/forge.ts");
const { notPublishedWords } = await import("./review-outcome.ts");

const REPO = repoSchema.parse("gitlab:gitlab.com/test-group1121950/bb-pr-reviews-sandbox");
const adapter = forgeFor(REPO);

const DRAFTS: Draft[] = [
  { id: 301, note: "Why sum here?" },
  { id: 302, note: "Name this total." },
];
// The handle the comments read gives these drafts.
const SHOWN = "drafts:301,302";

const LIST = read(`${P}/draft_notes`);
const REVIEWERS = read(`${P}/reviewers?per_page=100&page=1`);
const PUBLISH = `${P}/draft_notes/bulk_publish`;
const submission = (fields: Partial<ReviewSubmission>): ReviewSubmission => ({ reviewId: SHOWN, event: "COMMENT", body: "", headSha: HEAD, ...fields });
const refusedWith = (message: string | RegExp) => (error: unknown) => error instanceof Refusal && (typeof message === "string" ? error.message === message : message.test(error.message));

test("a comment is one bulk_publish marking the reader reviewed, with the summary, between two reads of the drafts", async () => {
  answerFrom(gitlab({ drafts: [...DRAFTS] }));
  await adapter.submitReview(REPO, 2, submission({ body: "Looks fine." }));
  assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { note: "Looks fine.", reviewer_state: "reviewed" }), LIST]);
});

test("a request for changes publishes, then reads back that GitLab recorded it", async () => {
  answerFrom(gitlab({ drafts: [...DRAFTS], reviewerState: "requested_changes" }));
  await adapter.submitReview(REPO, 2, submission({ event: "REQUEST_CHANGES" }));
  assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { reviewer_state: "requested_changes" }), LIST, read("user"), REVIEWERS]);
});

test("a request for changes GitLab answered without recording took the review, with a caveat: the comments went but the verdict didn't", async () => {
  answerFrom(gitlab({ drafts: [...DRAFTS], reviewerState: "reviewed" }));
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ event: "REQUEST_CHANGES" })), {
    kind: "summarySent",
    caveat: "Your comments were published, but GitLab didn't record your request for changes: it lists you as reviewed. Request changes on GitLab.",
    left: [null],
  });
});

test("a new review's request for changes GitLab published without recording it took the summary: the result says so, and nothing is refused", async () => {
  answerFrom(gitlab({ reviewerState: "reviewed" }));
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ reviewId: null, event: "REQUEST_CHANGES", body: "Needs work." })), {
    kind: "summarySent",
    caveat: "GitLab didn't record your request for changes: it lists you as reviewed. Request changes on GitLab.",
    left: [null],
  });
  assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { note: "Needs work.", reviewer_state: "requested_changes" }), read("user"), REVIEWERS], "with no drafts, none are read back");
});

test("an approval approves the head the reader viewed, then publishes the drafts and the summary", async () => {
  answerFrom(gitlab({ drafts: [...DRAFTS] }));
  await adapter.submitReview(REPO, 2, submission({ event: "APPROVE", body: "Ship it." }));
  assert.deepEqual(requests(), [LIST, write("POST", `${P}/approve`, { sha: HEAD }), write("POST", PUBLISH, { note: "Ship it." }), LIST]);
});

test("an approval with no drafts and no summary only approves", async () => {
  answerFrom(gitlab());
  await adapter.submitReview(REPO, 2, submission({ reviewId: null, event: "APPROVE" }));
  assert.deepEqual(requests(), [LIST, write("POST", `${P}/approve`, { sha: HEAD })]);
});

test("an approval of something that isn't a full commit sha is refused before anything is written", async () => {
  for (const headSha of ["da16e76", "HEAD", `${HEAD}\n`, "g".repeat(40)]) {
    answerFrom(gitlab({ drafts: [...DRAFTS] }));
    await assert.rejects(adapter.submitReview(REPO, 2, submission({ event: "APPROVE", headSha })), refusedWith("That isn't a commit's full sha."));
    assert.deepEqual(requests(), [LIST]);
  }
});

test("an approval GitLab refuses, as on a head that moved, publishes nothing", async () => {
  const state = gitlab({ drafts: [...DRAFTS] });
  state.failing.set("POST P/approve", failed(409, "SHA does not match HEAD of source branch"));
  answerFrom(state);
  await assert.rejects(adapter.submitReview(REPO, 2, submission({ event: "APPROVE", body: "Ship it." })), refusedWith("SHA does not match HEAD of source branch"));
  assert.deepEqual(requests(), [LIST, write("POST", `${P}/approve`, { sha: HEAD })]);
});

// Drafts saved on GitLab, or by any other client, publish with the review: GitLab would run them.
for (const event of ["COMMENT", "REQUEST_CHANGES", "APPROVE"] as const) {
  test(`a ${event} review whose draft, saved outside bb, holds /merge is refused, and nothing is written`, async () => {
    answerFrom(gitlab({ drafts: [DRAFTS[0], { id: 302, note: "Ready.\n/merge" }] }));
    await assert.rejects(
      adapter.submitReview(REPO, 2, submission({ event })),
      refusedWith("Your draft “Ready.” holds `/merge`, which GitLab would run as a quick action when it publishes your review. Nothing was submitted: edit or delete that draft on GitLab, then submit."),
    );
    assert.deepEqual(requests(), [LIST], "only the read of the drafts ran");
  });
}

test("drafts added or removed since the page read them refuse the review: it publishes only what the reader saw", async () => {
  for (const drafts of [[...DRAFTS, { id: 303, note: "Added on GitLab." }], [DRAFTS[0]]]) {
    answerFrom(gitlab({ drafts }));
    await assert.rejects(adapter.submitReview(REPO, 2, submission({})), refusedWith(/changed since the page read them/));
    assert.deepEqual(requests(), [LIST]);
  }
});

test("a publish GitLab refuses after the approval, with every draft still a draft, says the approval stands and the comments didn't go", async () => {
  const state = gitlab({ drafts: [...DRAFTS], keeps: [301, 302] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(422, "Unable to publish draft note."));
  answerFrom(state);
  await assert.rejects(
    adapter.submitReview(REPO, 2, submission({ event: "APPROVE" })),
    refusedWith("Approved. Your comments were not published: Unable to publish draft note. Submit them as a comment."),
  );
  assert.deepEqual(requests(), [LIST, write("POST", `${P}/approve`, { sha: HEAD }), write("POST", PUBLISH, {}), LIST]);
});

test("a summary GitLab refuses after it published the drafts took the review, and the summary counts as sent: the refusal is the caveat", async () => {
  const state = gitlab({ drafts: [...DRAFTS] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(422, "Note can't be blank"));
  answerFrom(state);
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ event: "APPROVE", body: "Ship it." })), {
    kind: "summarySent",
    caveat: "Approved. Your comments were published, but GitLab answered: Note can't be blank. Refresh to check whether your summary reached it.",
    left: [null],
  });
});

// GitLab can publish some drafts and keep others, answering the publish as done or refusing it
// (a 4xx after it published some): the caveat counts each, and leaves the drafts still there.
const THIRD: Draft = { id: 303, note: "And this." };
const partly: [string, Draft[], number[], Error | null, string][] = [
  ["answered as done, keeping 1 of 2", DRAFTS, [302], null, "1 of your 2 comments wasn't published and is still a draft. Submit it again."],
  ["answered as done, keeping 2 of 3", [...DRAFTS, THIRD], [302, 303], null, "2 of your 3 comments weren't published and are still drafts. Submit them again."],
  ["refused after publishing 1 of 2", DRAFTS, [302], failed(422, "Unable to publish draft note."), "1 of your 2 comments was published, and 1 is still a draft: Unable to publish draft note. Submit it again."],
  ["refused after publishing 1 of 3", [...DRAFTS, THIRD], [302, 303], failed(422, "Unable to publish draft note."), "1 of your 3 comments was published, and 2 are still drafts: Unable to publish draft note. Submit them again."],
  ["refused after publishing 2 of 3", [...DRAFTS, THIRD], [303], failed(422, "Unable to publish draft note."), "2 of your 3 comments were published, and 1 is still a draft: Unable to publish draft note. Submit it again."],
];
for (const [how, drafts, keeps, failure, caveat] of partly) {
  test(`a publish ${how} took the summary, and its caveat counts what is published and what is still a draft`, async () => {
    const state = gitlab({ drafts: [...drafts], keeps });
    if (failure !== null) state.failing.set("POST P/draft_notes/bulk_publish", failure);
    answerFrom(state);
    const reviewId = `drafts:${drafts.map((draft) => draft.id).join(",")}`;
    assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ reviewId, body: "Looks fine." })), { kind: "summarySent", caveat, left: [`drafts:${keeps.join(",")}`] });
  });
}

for (const [left, keeps] of [["still listed", [301, 302]], ["gone", []]] as const) {
  test(`a publish that doesn't answer in time may have taken the review, whatever the drafts (${left}): it is never sent again, nor read back as not published`, async () => {
    for (const event of ["COMMENT", "APPROVE"] as const) {
      const state = gitlab({ drafts: [...DRAFTS], keeps: [...keeps] });
      state.failing.set("POST P/draft_notes/bulk_publish", timedOut());
      answerFrom(state);
      const approved = event === "APPROVE" ? "Approved. " : "";
      assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ event, body: "Looks fine." })), {
        kind: "summarySent",
        caveat: `${approved}PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.`,
        left: [SHOWN, null],
      });
      assert.equal(requests().filter((request) => request.args.includes(PUBLISH)).length, 1, "sent once");
      assert.deepEqual(requests().at(-1), write("POST", PUBLISH, event === "APPROVE" ? { note: "Looks fine." } : { note: "Looks fine.", reviewer_state: "reviewed" }), "nothing after it");
    }
  });
}

test("a publish a gateway answers 504 for may have taken the review, though GitLab still lists the drafts: it is sent once and not read back", async () => {
  // Each as glab 1.138 reports it, recorded against a loopback server: a gateway's HTML page, a
  // one-line JSON message, a multiline one, and an object message, for which glab names no status.
  const failures = [
    gatewayFailed(504),
    gatewayFailed(502),
    failed(503, "503 Service Unavailable"),
    glabFailed(502, '{"message":"upstream\\nfailed"}', "glab: upstream\nfailed (HTTP 502)\n"),
    glabFailed(503, '{"message":{"base":["first line","second line"]}}', "glab: map[message:map[base:[first line second line]]]\n"),
    glabFailed(504, '{"message":"gateway\\ntimed out"}', "glab: gateway\ntimed out (HTTP 504)\n"),
  ];
  for (const failure of failures) {
    const state = gitlab({ drafts: [...DRAFTS], keeps: [301, 302] });
    state.failing.set("POST P/draft_notes/bulk_publish", failure);
    answerFrom(state);
    assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ body: "Looks fine." })), {
      kind: "summarySent",
      caveat: "PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.",
      left: [SHOWN, null],
    });
    assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { note: "Looks fine.", reviewer_state: "reviewed" })], `${failure.stderr}: bulk_publish ran once, and nothing read the drafts back`);
  }
});

test("a publish whose glab Node stopped for output over the limit, after GitLab's 422 status line, may have taken the review: it is unsure, not refused", async () => {
  // Node keeps what glab printed up to the limit: here the status line and headers, cut off before the body.
  const cutOff = Object.assign(new Error("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", status: 422, stdout: "", stderr: "" });
  const state = gitlab({ drafts: [...DRAFTS], keeps: [301, 302] });
  state.failing.set("POST P/draft_notes/bulk_publish", cutOff);
  answerFrom(state);
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ body: "Looks fine." })), {
    kind: "summarySent",
    caveat: "PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.",
    left: [SHOWN, null],
  });
});

test("an approval whose publish succeeds with a page that isn't JSON keeps Approved. and says the publish couldn't be confirmed", async () => {
  const state = gitlab({ drafts: [...DRAFTS] });
  state.answers.set("POST P/draft_notes/bulk_publish", "<!DOCTYPE html><html><body>Signed in</body></html>");
  answerFrom(state);
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ event: "APPROVE", body: "Ship it." })), {
    kind: "summarySent",
    caveat: "Approved. PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.",
    left: [SHOWN, null],
  });
  assert.deepEqual(requests(), [LIST, write("POST", `${P}/approve`, { sha: HEAD }), write("POST", PUBLISH, { note: "Ship it." })]);
});

// The rule after a publish is sent: GitLab may have posted the summary, so it counts as sent whatever
// follows, drafts or none, and the caveat says what isn't confirmed. Only a refusal before the publish,
// or a publish GitLab refused outright, is refused (the tests above and below).
// A 5xx, whatever its body, may come after GitLab acted: nothing says it refused the publish.
const HTML_500 = glabFailed(500, "<html><body><h1>500 Internal Server Error</h1></body></html>\n", "glab: HTTP 500\n");
const UNCHECKED = "GitLab published your review, but PR Reviews couldn't check that all of it went through: HTTP 504. Refresh to check it.";
const UNSURE = "PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.";
// Each with its caveat, and whether the drafts are read back: a publish no one can tell happened
// may have left every draft it sent, or none.
const afterPublish: [string, (state: GitLab) => void, (comments: string) => string, "unread" | "read"][] = [
  ["a 504 on the publish", (state) => state.failing.set("POST P/draft_notes/bulk_publish", gatewayFailed(504)), () => UNSURE, "unread"],
  ["an HTML 500 on the publish", (state) => state.failing.set("POST P/draft_notes/bulk_publish", HTML_500), () => UNSURE, "unread"],
  ["a JSON 500 on the publish", (state) => state.failing.set("POST P/draft_notes/bulk_publish", failed(500, "500 Internal Server Error")), () => UNSURE, "unread"],
  ["a failed read of the reader", (state) => state.failing.set("GET user", gatewayFailed(504)), () => UNCHECKED, "read"],
  ["a failed read of the reviewers", (state) => state.failing.set("GET P/reviewers?per_page=100&page=1", gatewayFailed(504)), () => UNCHECKED, "read"],
  ["an unrecorded request for changes", (state) => void (state.reviewerState = "reviewed"), (comments) => `${comments}GitLab didn't record your request for changes: it lists you as reviewed. Request changes on GitLab.`, "read"],
];
for (const [failure, fail, caveat, readBack] of afterPublish) {
  for (const drafts of [DRAFTS, []]) {
    const which = drafts.length === 0 ? "a new review, no drafts" : "with drafts";
    test(`a request for changes whose publish was sent, then ${failure} (${which}): the summary counts as sent, and the caveat says what isn't confirmed`, async () => {
      const state = gitlab({ drafts: [...drafts], reviewerState: "requested_changes" });
      fail(state);
      answerFrom(state);
      const reviewId = drafts.length === 0 ? null : SHOWN;
      assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ reviewId, event: "REQUEST_CHANGES", body: "Needs work." })), {
        kind: "summarySent",
        caveat: caveat(drafts.length === 0 ? "" : "Your comments were published, but "),
        left: readBack === "unread" && reviewId !== null ? [reviewId, null] : [null],
      });
      assert.equal(requests().filter((request) => request.args.includes(PUBLISH)).length, 1, "sent once");
    });
  }
}

test("a new review's publish GitLab refused outright published nothing: it is refused, so the reader keeps the summary", async () => {
  const state = gitlab();
  state.failing.set("POST P/draft_notes/bulk_publish", failed(400, "reviewer_state is invalid"));
  answerFrom(state);
  await assert.rejects(adapter.submitReview(REPO, 2, submission({ reviewId: null, event: "REQUEST_CHANGES", body: "Needs work." })), refusedWith("Your review was not published: reviewer_state is invalid. Submit it again."));
  assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { note: "Needs work.", reviewer_state: "requested_changes" })]);
});

test("a reader with 150 drafts submits them: GitLab lists them all at once, so they are read once, never paged", async () => {
  const drafts = Array.from({ length: 150 }, (_, index) => ({ id: 1000 + index, note: `Draft ${index}.` }));
  answerFrom(gitlab({ drafts }));
  await adapter.submitReview(REPO, 2, submission({ reviewId: `drafts:${drafts.map((draft) => draft.id).join(",")}` }));
  assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { reviewer_state: "reviewed" }), LIST]);
});

test("a request for changes by the 25th reviewer reads every page of reviewers and finds it recorded", async () => {
  answerFrom(gitlab({ drafts: [...DRAFTS], reviewerState: "requested_changes", otherReviewers: 24 }));
  await adapter.submitReview(REPO, 2, submission({ event: "REQUEST_CHANGES" }));
  assert.deepEqual(requests().at(-1), REVIEWERS);
});

test("discarding deletes only the drafts the reader confirmed; one written since stays", async () => {
  const state = gitlab({ drafts: [...DRAFTS, { id: 303, note: "Written since." }] });
  answerFrom(state);
  await adapter.discardReview(REPO, 2, SHOWN);
  assert.deepEqual(requests(), [write("DELETE", `${P}/draft_notes/301`), write("DELETE", `${P}/draft_notes/302`)]);
  assert.deepEqual(state.drafts.map((draft) => draft.id), [303]);
});

test("a review handle this adapter didn't make is refused before anything runs", async () => {
  answerFrom(gitlab());
  await assert.rejects(adapter.discardReview(REPO, 2, "drafts"), refusedWith(/isn't a GitLab review this page read/));
  assert.deepEqual(requests(), []);
});

test("what a publish GitLab refused outright tells the reader", () => {
  assert.equal(notPublishedWords(false, 3, "Boom."), "Your comments were not published: Boom. Submit them again.");
  assert.equal(notPublishedWords(true, 3, "Boom"), "Approved. Your comments were not published: Boom. Submit them as a comment.");
  assert.equal(notPublishedWords(false, 0, "Boom"), "Your review was not published: Boom. Submit it again.");
});
