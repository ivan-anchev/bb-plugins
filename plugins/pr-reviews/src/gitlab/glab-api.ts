// The only module that runs `glab`, and only as `glab api --hostname <host> …` on a host glab is
// signed in to (a GitLab repo key is minted only after sign-in.ts says so). An endpoint is built
// from typed parts; a body is JSON on stdin; a list is paged here, never by following a URL GitLab
// sent. Each answer is decoded here, so every failure, a bad answer included, is a refusal the app
// can show, and a write that may have happened says so. The GitLab adapter's features run through it.
import { z } from "zod";
import { jsonOrNull, parseHostCommandFailure, runGlab } from "../forge/host-command.ts";
import { parseRepo, type Repo } from "../forge/repo.ts";
import { restEndpoint, type Segment } from "./endpoint.ts";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { glabRefusalFor, graphqlRefusalOf, UNSURE, unreadableAnswerRefusal, writeFailureOf, type WriteFailure, type WriteResponse } from "./glab-refusal.ts";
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
  return glabApi(host, ["graphql", "--input", "-"], graphqlAnswer(decode), JSON.stringify({ query, variables }));
}

/** A GraphQL mutation, written as glabWrite writes: the document, a module constant, and its variables on stdin. */
export function graphqlMutation<T>(host: string, query: string, variables: Record<string, unknown>, decode: (json: unknown) => T): Promise<T> {
  return glabWrite(host, { method: "POST", endpoint: "graphql", body: { query, variables } }, graphqlAnswer(decode));
}

const graphqlAnswer =
  <T>(decode: (json: unknown) => T) =>
  (json: unknown): T => {
    const refusal = graphqlRefusalOf(json);
    if (refusal !== null) throw refusal;
    return decode(json);
  };

/** A write's outcome: GitLab's answer, or its failure (glab-refusal.ts). */
export type WriteOutcome<T> = { kind: "done"; answer: T } | WriteFailure;

/** A write: its HTTP method, its endpoint, and its body, sent as JSON on stdin; none for a delete. */
type WriteRequest = { method: "POST" | "PUT" | "DELETE"; endpoint: string; body?: object };

/**
 * `glab api --method <method>` on `host`, GitLab's answer read by `decode` (null for an answer with
 * no content). A failed write is a refusal; one whose outcome no one can tell may have reached
 * GitLab, so it says so (`unsure`) and is never sent again.
 */
export async function glabWrite<T>(host: string, request: WriteRequest, decode: (json: unknown) => T, unsure = UNSURE): Promise<T> {
  const outcome = await glabWriteOutcome(host, request, decode);
  switch (outcome.kind) {
    case "done":
      return outcome.answer;
    case "refused":
      throw outcome.refusal;
    case "unsure":
      throw new Refusal({ code: "invalid", message: unsure });
    default:
      return outcome satisfies never;
  }
}

/**
 * A write as glabWrite sends it, its outcome returned for a caller that reconciles it: GitLab's
 * answer, its refusal (a 4xx, or a glab that never started), or an outcome no one can tell, which
 * may yet have happened: glab failed once it ran, no answer in time, no response, a 5xx
 * (writeFailureOf), or a success in no JSON. Never sent twice.
 */
export async function glabWriteOutcome<T>(host: string, { method, endpoint, body }: WriteRequest, decode: (json: unknown) => T): Promise<WriteOutcome<T>> {
  const input = body === undefined ? [] : ["--input", "-"];
  let stdout: string;
  try {
    stdout = await runGlab(["api"], host, ["--include", "--method", method, endpoint, ...input], body === undefined ? undefined : JSON.stringify(body));
  } catch (error) {
    const failure = parseHostCommandFailure(error);
    return writeFailureOf(failure, includedResponseOf(failure.stdout));
  }
  const response = includedResponseOf(stdout);
  // why unsure: a run that printed no response, or a success whose body isn't JSON, as a proxy's
  // page, isn't GitLab's answer, so it says nothing of whether GitLab took the write.
  if (response === null) return { kind: "unsure" };
  if (response.body.trim() === "") return { kind: "done", answer: decodeJson(host, null, decode) };
  const json = jsonOrNull(response.body);
  return json === null ? { kind: "unsure" } : { kind: "done", answer: decodeJson(host, json, decode) };
}

/**
 * The response `glab api --include` printed: its status line, as "HTTP/1.1 504 Gateway Timeout",
 * then its headers, a blank line, and its body. Null when it printed none, as when no response came.
 *
 * why --include on a write: the status decides whether a failed write may have happened, and glab's
 * stderr names it only for some answers (an error whose message is an object reads "glab:
 * map[message:…]", with no status), so it is read from the response's own status line. The
 * headers are read for nothing; the token goes in the request's, never the response's.
 */
function includedResponseOf(stdout: string): WriteResponse | null {
  const status = /^HTTP\/[\d.]+ (\d{3})\b/.exec(stdout);
  const headEnd = /\r?\n\r?\n/.exec(stdout);
  if (status === null || headEnd === null) return null;
  return { status: Number(status[1]), body: stdout.slice(headEnd.index + headEnd[0].length) };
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
  return decodeAnswer(host, await glabRead(host, args, input), decode);
}

const decodeAnswer = <T>(host: string, stdout: string, decode: (json: unknown) => T): T => decodeJson(host, jsonOf(host, stdout), decode);

function jsonOf(host: string, stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw unreadableAnswerRefusal(host, "it isn't JSON");
  }
}

function decodeJson<T>(host: string, json: unknown, decode: (json: unknown) => T): T {
  try {
    return decode(json);
  } catch (error) {
    if (error instanceof z.ZodError) throw unreadableAnswerRefusal(host, issuesOf(error));
    throw error;
  }
}

// "data.currentUser: Invalid input: expected object, received null", each of zod's issues.
const issuesOf = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
