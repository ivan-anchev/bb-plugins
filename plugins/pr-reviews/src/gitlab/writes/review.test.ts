import assert from "node:assert/strict";
import { test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { ReviewSubmission } from "../../comments/review-schema.ts";
import { repoSchema } from "../../forge/repo.ts";
import { answerFrom, failed, gatewayFailed, gitlab, glabFailed, HEAD, P, read, requests, timedOut, write, type Draft } from "./test-glab.ts";

// The reader's GitLab review, submitted and discarded through a fake glab that keeps their drafts
// (test-glab.ts): every write acts on the drafts the page showed, and what GitLab did is read back.
const { forgeFor } = await import("../../forge/forge.ts");
const { outcomeWords } = await import("./review-outcome.ts");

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
  });
});

test("a new review's request for changes GitLab published without recording it took the summary: the result says so, and nothing is refused", async () => {
  answerFrom(gitlab({ reviewerState: "reviewed" }));
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ reviewId: null, event: "REQUEST_CHANGES", body: "Needs work." })), {
    kind: "summarySent",
    caveat: "GitLab didn't record your request for changes: it lists you as reviewed. Request changes on GitLab.",
  });
  assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { note: "Needs work.", reviewer_state: "requested_changes" }), LIST, read("user"), REVIEWERS]);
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

test("a publish that fails after the approval, with every draft still a draft, says the approval stands and the comments didn't go", async () => {
  const state = gitlab({ drafts: [...DRAFTS], keeps: [301, 302] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(500, "Unable to publish draft note."));
  answerFrom(state);
  await assert.rejects(
    adapter.submitReview(REPO, 2, submission({ event: "APPROVE" })),
    refusedWith("Approved. Your comments were not published: Unable to publish draft note. Submit them as a comment."),
  );
  assert.deepEqual(requests(), [LIST, write("POST", `${P}/approve`, { sha: HEAD }), write("POST", PUBLISH, {}), LIST]);
});

test("a summary GitLab refuses after it published the drafts took the review but not the summary, whose refusal is the caveat", async () => {
  const state = gitlab({ drafts: [...DRAFTS] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(422, "Note can't be blank"));
  answerFrom(state);
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ event: "APPROVE", body: "Ship it." })), {
    kind: "summaryHeld",
    caveat: "Approved. Your comments were published, but GitLab answered: Note can't be blank. Refresh to check whether your summary reached it.",
  });
});

test("a publish GitLab answers as done while keeping a draft says which are still drafts", async () => {
  answerFrom(gitlab({ drafts: [...DRAFTS], keeps: [302] }));
  await assert.rejects(adapter.submitReview(REPO, 2, submission({})), refusedWith("1 of your 2 comments weren't published and are still drafts. Submit them again."));
});

for (const [left, keeps] of [["still listed", [301, 302]], ["gone", []]] as const) {
  test(`a publish that doesn't answer in time may have taken the review, whatever the drafts (${left}): it is never sent again, nor read back as not published`, async () => {
    for (const event of ["COMMENT", "APPROVE"] as const) {
      const state = gitlab({ drafts: [...DRAFTS], keeps: [...keeps] });
      state.failing.set("POST P/draft_notes/bulk_publish", timedOut());
      answerFrom(state);
      const approved = event === "APPROVE" ? "Approved. " : "";
      assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ event, body: "Looks fine." })), {
        kind: "summaryHeld",
        caveat: `${approved}PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.`,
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
      kind: "summaryHeld",
      caveat: "PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.",
    });
    assert.deepEqual(requests(), [LIST, write("POST", PUBLISH, { note: "Looks fine.", reviewer_state: "reviewed" })], `${failure.stderr}: bulk_publish ran once, and nothing read the drafts back`);
  }
});

test("an approval whose publish succeeds with a page that isn't JSON keeps Approved. and says the publish couldn't be confirmed", async () => {
  const state = gitlab({ drafts: [...DRAFTS] });
  state.answers.set("POST P/draft_notes/bulk_publish", "<!DOCTYPE html><html><body>Signed in</body></html>");
  answerFrom(state);
  assert.deepEqual(await adapter.submitReview(REPO, 2, submission({ event: "APPROVE", body: "Ship it." })), {
    kind: "summaryHeld",
    caveat: "Approved. PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.",
  });
  assert.deepEqual(requests(), [LIST, write("POST", `${P}/approve`, { sha: HEAD }), write("POST", PUBLISH, { note: "Ship it." })]);
});

test("a new review's publish that GitLab didn't confirm had no drafts to take, so its words refuse it", async () => {
  const state = gitlab();
  state.failing.set("POST P/draft_notes/bulk_publish", gatewayFailed(504));
  answerFrom(state);
  await assert.rejects(adapter.submitReview(REPO, 2, submission({ reviewId: null, event: "APPROVE", body: "Ship it." })), refusedWith("Approved. PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again."));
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

test("what a partly taken review tells the reader", () => {
  const outcome = { approved: false, submitted: 3, left: 0, failure: null, summary: false };
  assert.equal(outcomeWords(outcome), null, "all published");
  assert.equal(outcomeWords({ ...outcome, left: 1 }), "1 of your 3 comments weren't published and are still drafts. Submit them again.");
  assert.equal(outcomeWords({ ...outcome, left: 3, failure: "Boom." }), "Your comments were not published: Boom. Submit them again.");
  assert.equal(outcomeWords({ ...outcome, left: 2, failure: "Boom" }), "1 of your 3 comments were published, and 2 are still drafts: Boom. Submit them again.");
  assert.equal(outcomeWords({ ...outcome, submitted: 0, failure: "Boom", summary: true }), "GitLab answered: Boom. Refresh to check whether your summary reached it.");
  assert.equal(outcomeWords({ ...outcome, approved: true, left: 3, failure: "Boom" }), "Approved. Your comments were not published: Boom. Submit them as a comment.");
});
