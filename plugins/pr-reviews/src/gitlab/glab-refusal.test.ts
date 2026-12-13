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

// Recorded from glab 1.138 against a loopback server: an HTML answer gets only its status.
test("a write a gateway answered 502, 503 or 504 is unsure, whether its page is HTML or JSON; any other failure is refused", () => {
  const kindOf = (fields: object) => writeFailureOf(failure(fields)).kind;
  assert.equal(kindOf({ code: 1, stdout: "<html><body><h1>504 Gateway Time-out</h1></body></html>", stderr: "glab: HTTP 504\n" }), "unsure");
  assert.equal(kindOf({ code: 1, stdout: "<html>Bad Gateway</html>", stderr: "glab: HTTP 502\n" }), "unsure");
  assert.equal(kindOf({ code: 1, stdout: '{"message":"503 Service Unavailable"}', stderr: "glab: 503 Service Unavailable (HTTP 503)\n" }), "unsure");
  assert.equal(kindOf({ code: 1, stdout: "<html>Internal Server Error</html>", stderr: "glab: HTTP 500\n" }), "refused");
  assert.equal(kindOf({ code: 1, stdout: '{"message":"404 Project Not Found"}', stderr: "glab: 404 Project Not Found (HTTP 404)\n" }), "refused");
  assert.equal(kindOf({ code: 1, stdout: '{"message":"HTTP 504 in a note"}', stderr: "glab: HTTP 504 in a note (HTTP 422)\n" }), "refused");
});
