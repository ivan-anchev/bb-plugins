import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHostCommandFailure } from "../forge/host-command.ts";
import { glabRefusalFor, graphqlRefusalOf, writeFailureOf } from "./glab-refusal.ts";

// Failures as glab 1.138 prints them, recorded from gitlab.com.
const failure = (fields: object) => parseHostCommandFailure(Object.assign(new Error("Command failed"), fields));
const messageOf = (fields: object) => glabRefusalFor(failure(fields)).message;

test("glab missing says to install it", () => {
  assert.equal(messageOf({ code: "ENOENT" }), "PR Reviews needs the GitLab CLI. Install glab and make sure it is on your PATH, then Refresh.");
});

test("a read the timeout stopped says GitLab didn't answer", () => {
  assert.equal(messageOf({ code: null, killed: true, signal: "SIGTERM" }), "GitLab didn't answer in time. Try again.");
});

test("a REST failure shows GitLab's message", () => {
  assert.equal(messageOf({ code: 1, stdout: '{"message":"404 Project Not Found"}', stderr: "glab: 404 Project Not Found (HTTP 404)\n" }), "404 Project Not Found");
  assert.equal(messageOf({ code: 1, stdout: '{"message":{"title":["is too long"]}}', stderr: "glab: 400 Bad Request (HTTP 400)\n" }), "title is too long");
  assert.equal(messageOf({ code: 1, stdout: '{"error":"insufficient_scope"}', stderr: "glab: 403 Forbidden (HTTP 403)\n" }), "insufficient_scope");
});

test("a GraphQL answer with errors is a refusal in GitLab's words", () => {
  const stdout = JSON.stringify({ errors: [{ message: "Field 'nope' doesn't exist on type 'CurrentUser'" }] });
  assert.equal(messageOf({ code: 1, stdout, stderr: "glab: Field 'nope' doesn't exist on type 'CurrentUser'\n" }), "GitLab refused it: Field 'nope' doesn't exist on type 'CurrentUser'");
  assert.equal(graphqlRefusalOf(JSON.parse(stdout))?.message, "GitLab refused it: Field 'nope' doesn't exist on type 'CurrentUser'");
  assert.equal(graphqlRefusalOf({ data: { currentUser: null } }), null);
});

test("anything else shows glab's first stderr line", () => {
  assert.equal(messageOf({ code: 1, stdout: "", stderr: "\nglab: dial tcp: lookup gitlab.example.com: no such host\nmore\n" }), "dial tcp: lookup gitlab.example.com: no such host");
});

// Recorded from glab 1.138 against a loopback server: what a write's response says on stderr
// depends on its body, and for an object message names no status at all. A write's failure is
// classed by its status alone: a 4xx is GitLab's refusal, anything else may have happened.
test("a write answered with a 4xx is refused, in GitLab's words where it gives them", () => {
  const outcome = (status: number, body: string, stderr: string) => writeFailureOf(failure({ code: 1, stdout: "unused: the response's body is", stderr }), { status, body });
  const refusals = [
    outcome(400, '{"message":"reviewer_state is invalid"}', "glab: reviewer_state is invalid (HTTP 400)\n"),
    outcome(403, '{"message":"403 Forbidden"}', "glab: 403 Forbidden (HTTP 403)\n"),
    outcome(404, "<html>Not Found</html>", "glab: HTTP 404\n"),
    outcome(422, '{"message":{"base":["first line","second line"]}}', "glab: map[message:map[base:[first line second line]]]\n"),
  ].map((failed) => failed.kind === "refused" && failed.refusal.message);
  assert.deepEqual(refusals, ["reviewer_state is invalid", "403 Forbidden", "HTTP 404", "base first line, second line"]);
});

test("a write answered with a 5xx, whatever its body, or with no response is unsure", () => {
  const outcome = (status: number, body: string, stderr: string) => writeFailureOf(failure({ code: 1, stdout: "unused: the response's body is", stderr }), { status, body });
  const kinds = [
    outcome(500, "<html>Internal Server Error</html>", "glab: HTTP 500\n"),
    outcome(500, '{"message":"500 Internal Server Error"}', "glab: 500 Internal Server Error (HTTP 500)\n"),
    outcome(502, '{"message":"upstream\\nfailed"}', "glab: upstream\nfailed (HTTP 502)\n"),
    outcome(503, '{"message":{"base":["first line","second line"]}}', "glab: map[message:map[base:[first line second line]]]\n"),
    outcome(504, "<html><body><h1>504 Gateway Time-out</h1></body></html>", "glab: HTTP 504\n"),
    writeFailureOf(failure({ code: null, killed: true, signal: "SIGTERM" }), null),
    writeFailureOf(failure({ code: 1, stdout: "", stderr: "glab: dial tcp: lookup gitlab.example.com: no such host\n" }), null),
  ].map((failed) => failed.kind);
  assert.deepEqual(kinds, ["unsure", "unsure", "unsure", "unsure", "unsure", "unsure", "unsure"]);
});

test("a write glab couldn't start sent nothing, so it is refused", () => {
  const missing = writeFailureOf(failure({ code: "ENOENT" }), null);
  assert.equal(missing.kind === "refused" && missing.refusal.message, "PR Reviews needs the GitLab CLI. Install glab and make sure it is on your PATH, then Refresh.");
});
