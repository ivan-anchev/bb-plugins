// What a failed glab run tells the reader: a refusal the app shows beside its data. Pure. glab
// prints GitLab's error response on stdout, `{"message": …}` from REST or `{"errors": […]}` from
// GraphQL, and its own one-line summary on stderr, as "glab: 404 Project Not Found (HTTP 404)".
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { firstLine, jsonOrNull, type HostCommandFailure } from "../forge/host-command.ts";

export function glabRefusalFor(failure: HostCommandFailure): Refusal {
  if (failure.code === "ENOENT") return invalid("PR Reviews needs the GitLab CLI. Install glab and make sure it is on your PATH, then Refresh.");
  if (failure.killed) return invalid("GitLab didn't answer in time. Try again.");
  return invalid(gitlabWordsOf(failure.stdout) ?? firstLine(failure.stderr)?.replace(/^glab: /, "") ?? "The GitLab CLI failed.");
}

/**
 * A failed write. One the timeout stopped may have reached GitLab, and sending it again could do it
 * twice, so it says so (`unsure`) and is never sent again; the reader checks and decides. `refused`
 * words a refusal of GitLab's, as a review that approved but couldn't publish says so.
 */
export function glabWriteRefusalFor(failure: HostCommandFailure, { unsure = UNSURE, refused = (words: string) => words }: WriteWords = {}): Refusal {
  if (failure.killed) return invalid(unsure);
  return invalid(refused(glabRefusalFor(failure).message));
}

/** What a failed write says: when it timed out, and how GitLab's refusal reads. */
export type WriteWords = { unsure?: string; refused?(words: string): string };

const UNSURE = "GitLab didn't answer in time, so it may have happened anyway. Refresh to check before trying again.";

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
