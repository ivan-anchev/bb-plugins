// The tools' tests (server/issues/issues.test.ts) show each refusal the manager meets; these, what
// a ticket is, and the refusals no tool test reaches.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jiraTicketSchema } from "./jira-ticket.ts";

const TICKET = { key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" };

/** What parsing the ticket refuses with, each issue's message; [] when it parses. */
const refusals = (ticket: object): string[] => jiraTicketSchema.safeParse(ticket).error?.issues.map(({ message }) => message) ?? [];

test("a Jira ticket is a key and its https /browse/ link, on any site and port", () => {
  assert.deepEqual(jiraTicketSchema.parse(TICKET), TICKET);
  assert.deepEqual(refusals({ key: "PLATFORM_2-9", url: "https://jira.example.com:8443/browse/PLATFORM_2-9" }), []);
});

test("a link spelled another way is kept as a URL writes it back: no default port, a lower-case host and scheme", () => {
  for (const url of ["https://acme.atlassian.net:443/browse/ABC-1234", "https://ACME.Atlassian.NET/browse/ABC-1234", "HTTPS://acme.atlassian.net/browse/ABC-1234"]) {
    assert.deepEqual(jiraTicketSchema.parse({ ...TICKET, url }), TICKET, url);
  }
  assert.deepEqual(jiraTicketSchema.parse(jiraTicketSchema.parse({ ...TICKET, url: "https://ACME.atlassian.net:443/browse/ABC-1234" })), TICKET, "a kept link parses back unchanged");
});

test("a bad key is refused alone, never also for a link that names it", () => {
  assert.deepEqual(refusals({ key: "abc-1234", url: "https://acme.atlassian.net/browse/abc-1234" }), ["A Jira key is in capitals: write ABC-1234, not abc-1234."]);
  assert.match(refusals({ ...TICKET, key: "ABC" }).join("\n"), /^A Jira key is its project's key .+, as ABC-1234; "ABC" isn't one\.$/);
});

test("a link with a sign-in, or that isn't a URL, is refused, naming the link to give", () => {
  assert.deepEqual(refusals({ ...TICKET, url: "https://me:secret@acme.atlassian.net/browse/ABC-1234" }), ['A Jira link carries no sign-in: drop the part before "@" and give https://acme.atlassian.net/browse/ABC-1234.']);
  assert.deepEqual(refusals({ ...TICKET, url: "acme/browse/ABC-1234" }), ['A Jira link is the ticket\'s https link, as https://acme.atlassian.net/browse/ABC-1234; "acme/browse/ABC-1234" isn\'t a URL.']);
});
