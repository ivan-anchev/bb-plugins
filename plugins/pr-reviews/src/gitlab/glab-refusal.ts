// What a failed glab run tells the reader: a refusal the app shows beside its data, or for a write
// whose outcome no one can tell, that it may have happened. Pure. glab prints GitLab's error
// response on stdout, `{"message": …}` from REST or `{"errors": […]}` from GraphQL, and its own
// summary on stderr, as "glab: 404 Project Not Found (HTTP 404)". A write's status comes from the
// response's status line (glab-api.ts), since that summary names it only for some answers.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { exited, firstLine, jsonOrNull, neverStarted, type HostCommandFailure } from "../forge/host-command.ts";

export function glabRefusalFor(failure: HostCommandFailure): Refusal {
  if (failure.code === "ENOENT") return invalid("PR Reviews needs the GitLab CLI. Install glab and make sure it is on your PATH, then Refresh.");
  if (failure.killed) return invalid("GitLab didn't answer in time. Try again.");
  return invalid(gitlabWordsOf(failure.stdout) ?? firstLine(failure.stderr)?.replace(/^glab: /, "") ?? "The GitLab CLI failed.");
}

/**
 * A write GitLab refused (a 4xx), in its words where it gave them, or one glab never started; or one
 * whose outcome no one can tell (`unsure`), which may have reached GitLab: glab failed once it ran,
 * the timeout stopped it, no response came, or the answer was a 5xx.
 */
export type WriteFailure = { kind: "refused"; refusal: Refusal } | { kind: "unsure" };

/** A write's HTTP response, as `glab api --include` printed it: its status and its body. */
export type WriteResponse = { status: number; body: string };

/**
 * What a failed write's run says, by the class of its status: `response` is the one glab printed,
 * null when no response came. A 4xx is GitLab's refusal, though it may have acted before it
 * refused (it can publish drafts, then answer 422), so a caller whose write does several things
 * reads back what it did. Anything else may have reached GitLab, whatever the body says. Only a
 * glab that never started (a spawn error, as ENOENT for one not installed) surely sent nothing; one
 * Node stopped once it ran, by the timeout or for output over the limit, may have sent the write,
 * and what it printed may be cut off, a status line with no body included, so it is unsure whatever
 * that says. Only a glab that ran to its exit printed GitLab's whole answer.
 */
export function writeFailureOf(failure: HostCommandFailure, response: WriteResponse | null): WriteFailure {
  if (neverStarted(failure)) return { kind: "refused", refusal: glabRefusalFor(failure) };
  if (!exited(failure) || response === null || !isClientError(response.status)) return { kind: "unsure" };
  return { kind: "refused", refusal: glabRefusalFor({ ...failure, stdout: response.body }) };
}

const isClientError = (status: number) => status >= 400 && status < 500;

/** What an unsure write says by default: sending it again could do it twice, so it isn't. */
export const UNSURE = "GitLab didn't confirm it, so it may have happened anyway. Refresh to check before trying again.";

/** A GraphQL answer that carries `errors`, as a refusal in GitLab's words; null when it carries none. */
export function graphqlRefusalOf(json: unknown): Refusal | null {
  const answer = graphqlErrorsSchema.safeParse(json);
  return answer.success ? invalid(`GitLab refused it: ${answer.data.errors.map((error) => error.message).join(" ")}`) : null;
}

/** An answer from GitLab at `host` that isn't what the plugin reads, as a proxy's HTML page or a changed schema. */
export const unreadableAnswerRefusal = (host: string, why: string): Refusal => invalid(`GitLab at ${host} answered with something PR Reviews can't read: ${why}.`);

const invalid = (message: string) => new Refusal({ code: "invalid", message });

const graphqlErrorsSchema = z.object({ errors: z.array(z.object({ message: z.string() })).min(1) });

// GitLab's REST errors: `message` is a string, or for a validation failure an object of field
// names to their messages; some routes answer with `error` instead.
const restErrorSchema = z.union([
  z.object({ message: z.string() }).transform(({ message }) => message),
  z.object({ message: z.record(z.string(), z.array(z.string())) }).transform(({ message }) => Object.entries(message).map(([field, said]) => `${field} ${said.join(", ")}`).join("; ")),
  z.object({ error: z.string() }).transform(({ error }) => error),
]);

function gitlabWordsOf(stdout: string): string | null {
  const json = jsonOrNull(stdout);
  const graphql = graphqlRefusalOf(json);
  if (graphql !== null) return graphql.message;
  const rest = restErrorSchema.safeParse(json);
  return rest.success ? rest.data : null;
}
