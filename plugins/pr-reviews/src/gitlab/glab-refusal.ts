// What a failed glab run tells the reader: a refusal the app shows beside its data, or for a write
// whose outcome no one can tell, that it may have happened. Pure. glab prints GitLab's error
// response on stdout, `{"message": …}` from REST or `{"errors": […]}` from GraphQL, and its own
// summary on stderr, as "glab: 404 Project Not Found (HTTP 404)". A write's status comes from the
// response's status line (glab-api.ts), since that summary names it only for some answers.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { firstLine, jsonOrNull, type HostCommandFailure } from "../forge/host-command.ts";

export function glabRefusalFor(failure: HostCommandFailure): Refusal {
  if (failure.code === "ENOENT") return invalid("PR Reviews needs the GitLab CLI. Install glab and make sure it is on your PATH, then Refresh.");
  if (failure.killed) return invalid("GitLab didn't answer in time. Try again.");
  return invalid(gitlabWordsOf(failure.stdout) ?? firstLine(failure.stderr)?.replace(/^glab: /, "") ?? "The GitLab CLI failed.");
}

/**
 * A write GitLab refused, in its words; or one whose outcome no one can tell (`unsure`), which may
 * have reached GitLab: the timeout stopped it, a gateway in front of GitLab answered for it, or the
 * answer carries no words of GitLab's.
 */
export type WriteFailure = { kind: "refused"; refusal: Refusal } | { kind: "unsure" };

/** A write's HTTP response, as `glab api --include` printed it: its status and its body. */
export type WriteResponse = { status: number; body: string };

/**
 * What a failed write's run says: `response` is the one glab printed, null when no response came,
 * as when glab couldn't reach the host, which refuses it in glab's words.
 */
export function writeFailureOf(failure: HostCommandFailure, response: WriteResponse | null): WriteFailure {
  if (failure.killed) return { kind: "unsure" };
  if (response === null) return { kind: "refused", refusal: glabRefusalFor(failure) };
  const words = GATEWAY.includes(response.status) ? null : gitlabWordsOf(response.body);
  return words === null ? { kind: "unsure" } : { kind: "refused", refusal: invalid(words) };
}

// why a gateway's answer is no refusal: a 502, 503 or 504 comes from whatever stands in front of
// GitLab, which may have passed the request on before it gave up waiting for GitLab's answer. Nor
// is any other status without GitLab's error in its body, as an HTML 500: whoever wrote that page,
// GitLab or a proxy, it says nothing of whether GitLab did the write before it failed.
const GATEWAY: readonly number[] = [502, 503, 504];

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
