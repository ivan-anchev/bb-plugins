// The only module that runs `glab`, and only as `glab api --hostname <host> …` on a host glab is
// signed in to (a GitLab repo key is minted only after sign-in.ts says so). An endpoint is built
// from typed parts; a body is JSON on stdin; a list is paged here, never by following a URL GitLab
// sent. Each read's answer is decoded here, so every failure, a bad answer included, is a refusal
// the app can show. The GitLab adapter's features read through it.
import { z } from "zod";
import { parseHostCommandFailure, runGlab } from "../forge/host-command.ts";
import { parseRepo, type Repo } from "../forge/repo.ts";
import { restEndpoint, type Segment } from "./endpoint.ts";
import { glabRefusalFor, graphqlRefusalOf, unreadableAnswerRefusal } from "./glab-refusal.ts";
import type { Paged } from "./graphql-page.ts";

// GitLab's largest page.
const PER_PAGE = 100;

/** A GraphQL read's variables: text, or a list of it. */
type Variables = Record<string, string | readonly string[]>;

/** The nodes on a read's first page and every page after it, each read from the cursor GitLab gave, with the read's own `variables`. */
export async function allNodes<T>(host: string, variables: Variables, { first, later }: Paged<T>): Promise<T[]> {
  const nodes = [...first.nodes];
  for (let cursor = first.next; cursor !== null; ) {
    const page = await graphql(host, later.query, { ...variables, after: cursor }, later.parse);
    nodes.push(...page.nodes);
    cursor = page.next;
  }
  return nodes;
}

/** A GitLab key's host and project path. Only forgeFor's GitLab adapter reads GitLab, so a GitHub key here is a bug. */
export function gitlabProject(repo: Repo): { host: string; path: string } {
  const parts = parseRepo(repo);
  if (parts.forge !== "gitlab") throw new Error(`Not a GitLab project: ${repo}`);
  return { host: parts.host, path: parts.path };
}

/** Every item of a REST list, page by page, until a page holds fewer than PER_PAGE. */
export async function allPages<T>(host: string, segments: Segment[], query: Record<string, string>, item: z.ZodType<T>): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page++) {
    const batch = await glabApi(host, [restEndpoint(segments, { ...query, per_page: PER_PAGE, page })], z.array(item).parse);
    items.push(...batch);
    if (batch.length < PER_PAGE) return items;
  }
}

/**
 * A GraphQL read: the query, a module constant, and its variables go on stdin. An answer with
 * `errors` is a refusal; `decode` reads the rest.
 */
export function graphql<T>(host: string, query: string, variables: Variables, decode: (json: unknown) => T): Promise<T> {
  return glabApi(host, ["graphql", "--input", "-"], (json) => {
    const refusal = graphqlRefusalOf(json);
    if (refusal !== null) throw refusal;
    return decode(json);
  }, JSON.stringify({ query, variables }));
}

/** `glab api` on `host`: what GitLab answered, as it sent it. A failed run is a refusal. */
export async function glabRead(host: string, args: string[], input?: string): Promise<string> {
  try {
    return await runGlab(["api"], host, args, input);
  } catch (error) {
    throw glabRefusalFor(parseHostCommandFailure(error));
  }
}

/**
 * `glab api` on `host`, its answer read by `decode`. A failed run, and an answer that isn't the JSON
 * `decode` reads (a proxy's maintenance page, a schema GitLab changed), are refusals, so a host
 * that answers badly fails its own read and nothing else.
 */
export async function glabApi<T>(host: string, args: string[], decode: (json: unknown) => T, input?: string): Promise<T> {
  const stdout = await glabRead(host, args, input);
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw unreadableAnswerRefusal(host, "it isn't JSON");
  }
  try {
    return decode(json);
  } catch (error) {
    if (error instanceof z.ZodError) throw unreadableAnswerRefusal(host, issuesOf(error));
    throw error;
  }
}

// "data.currentUser: Invalid input: expected object, received null", each of zod's issues.
const issuesOf = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
