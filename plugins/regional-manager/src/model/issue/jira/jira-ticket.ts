// The Jira ticket an issue was started from: its key and its link, as the manager gives them. The
// plugin never calls Jira: the Board shows the key as a badge that opens the link, and nothing more
// is read of the ticket. why one type, parsed here: the tools, the store, the Board's row and both
// badges carry it unchanged, so its rules hold wherever it is.
import { z } from "zod";

/** A Jira issue key: its project's key (a capital letter, then 1 to 9 capitals, digits or underscores), a dash, and its number, with no leading zero. */
const KEY = /^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8}$/;

const EXAMPLE = "ABC-1234";

const jiraKeySchema = z
  .string()
  // why not continuable: the link is judged against a valid key only.
  .superRefine((key, ctx) => {
    const problem = keyProblem(key);
    if (problem !== null) ctx.addIssue({ code: "custom", message: problem, continue: false });
  })
  .brand<"jiraKey">();
type JiraKey = z.infer<typeof jiraKeySchema>;

/**
 * A Jira ticket: its key, and its https link, `<site>/browse/<key>`, with no sign-in, query or
 * fragment, kept as URL writes it back (`https://JIRA.example.com:443/…` is kept as
 * `https://jira.example.com/…`). why the key read from the link too: the two are one fact, so a link
 * to another ticket is refused rather than shown under the wrong key.
 */
export const jiraTicketSchema = z
  .strictObject({ key: jiraKeySchema, url: z.string().max(2_000) })
  .superRefine(({ key, url }, ctx) => {
    const problem = urlProblem(key, url);
    // why not continuable: only a link judged good is rewritten.
    if (problem !== null) ctx.addIssue({ code: "custom", path: ["url"], message: problem, continue: false });
  })
  // why the link as URL writes it back: one ticket keeps one spelling, whatever case or default port it came in.
  .overwrite(({ key, url }) => ({ key, url: new URL(url).href }));
export type JiraTicket = z.infer<typeof jiraTicketSchema>;

// ------------------------------------------------------------------ layer 2

/** Why `key` isn't a Jira key, naming the fix; null when it is one. */
function keyProblem(key: string): string | null {
  if (KEY.test(key)) return null;
  const upper = key.toUpperCase();
  const unpadded = upper.replace(/-0+(?=\d)/, "-");
  if (unpadded !== upper && KEY.test(unpadded)) return `A Jira key's number has no leading zero: write ${unpadded}, not ${key}.`;
  if (KEY.test(upper)) return `A Jira key is in capitals: write ${upper}, not ${key}.`;
  return `A Jira key is its project's key (a capital letter, then 1 to 9 capitals, digits or underscores), a dash and the ticket's number, as ${EXAMPLE}; ${JSON.stringify(key)} isn't one.`;
}

/** Why `url` isn't the https link of the ticket `key`, naming the fix; null when it is. */
function urlProblem(key: JiraKey, url: string): string | null {
  if (!URL.canParse(url)) return `A Jira link is the ticket's https link, as https://acme.atlassian.net/browse/${key}; ${JSON.stringify(url)} isn't a URL.`;
  const link = new URL(url);
  const wanted = `https://${link.host}/browse/${key}`;
  if (link.protocol !== "https:") return `A Jira link is https only: give ${wanted}, not a ${link.protocol.slice(0, -1)} link.`;
  if (link.username !== "" || link.password !== "") return `A Jira link carries no sign-in: drop the part before "@" and give ${wanted}.`;
  // why the raw text: URL drops an empty "?" or "#".
  if (url.includes("?") || url.includes("#")) return `A Jira link has no query or fragment: drop what follows "?" or "#" and give ${wanted}.`;
  // why the raw text: URL reads `https:acme…` as if it had its "//"; such a link is refused, not guessed at.
  if (!/^https:\/\//i.test(url)) return `A Jira link starts with https and two slashes: give ${wanted}, not ${url}.`;
  const browsed = /^\/browse\/([^/]+)$/.exec(link.pathname)?.[1] ?? null;
  if (browsed === null) return `A Jira link's path is exactly /browse/${key}: give ${wanted}, not ${link.pathname}.`;
  if (browsed !== key) return `The link is to ${browsed}, not ${key}: give the same ticket in key and url, as ${wanted}.`;
  return null;
}
