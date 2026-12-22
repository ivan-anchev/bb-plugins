import { z } from "zod";

const KEY = /^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8}$/;

const EXAMPLE = "ABC-1234";

const jiraKeySchema = z
  .string()
  .superRefine((key, ctx) => {
    const problem = keyProblem(key);
    if (problem !== null) ctx.addIssue({ code: "custom", message: problem, continue: false });
  })
  .brand<"jiraKey">();
type JiraKey = z.infer<typeof jiraKeySchema>;

export const jiraTicketSchema = z
  .strictObject({ key: jiraKeySchema, url: z.string().max(2_000) })
  .superRefine(({ key, url }, ctx) => {
    const problem = urlProblem(key, url);
    if (problem !== null) ctx.addIssue({ code: "custom", path: ["url"], message: problem, continue: false });
  })
  .overwrite(({ key, url }) => ({ key, url: new URL(url).href }));
export type JiraTicket = z.infer<typeof jiraTicketSchema>;

function keyProblem(key: string): string | null {
  if (KEY.test(key)) return null;
  const upper = key.toUpperCase();
  const unpadded = upper.replace(/-0+(?=\d)/, "-");
  if (unpadded !== upper && KEY.test(unpadded)) return `A Jira key's number has no leading zero: write ${unpadded}, not ${key}.`;
  if (KEY.test(upper)) return `A Jira key is in capitals: write ${upper}, not ${key}.`;
  return `A Jira key is its project's key (a capital letter, then 1 to 9 capitals, digits or underscores), a dash and the ticket's number, as ${EXAMPLE}; ${JSON.stringify(key)} isn't one.`;
}

function urlProblem(key: JiraKey, url: string): string | null {
  if (!URL.canParse(url)) return `A Jira link is the ticket's https link, as https://acme.atlassian.net/browse/${key}; ${JSON.stringify(url)} isn't a URL.`;
  const link = new URL(url);
  const wanted = `https://${link.host}/browse/${key}`;
  if (link.protocol !== "https:") return `A Jira link is https only: give ${wanted}, not a ${link.protocol.slice(0, -1)} link.`;
  if (link.username !== "" || link.password !== "") return `A Jira link carries no sign-in: drop the part before "@" and give ${wanted}.`;
  if (url.includes("?") || url.includes("#")) return `A Jira link has no query or fragment: drop what follows "?" or "#" and give ${wanted}.`;
  if (!/^https:\/\//i.test(url)) return `A Jira link starts with https and two slashes: give ${wanted}, not ${url}.`;
  const browsed = /^\/browse\/([^/]+)$/.exec(link.pathname)?.[1] ?? null;
  if (browsed === null) return `A Jira link's path is exactly /browse/${key}: give ${wanted}, not ${link.pathname}.`;
  if (browsed !== key) return `The link is to ${browsed}, not ${key}: give the same ticket in key and url, as ${wanted}.`;
  return null;
}
