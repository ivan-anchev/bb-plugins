import { z } from "zod";
import type { PrUnavailable } from "../../../model/verdict/pr.ts";
import { connectionFailed, firstLine, jsonOrNull, parseHostCommandFailure, type HostCommandFailure, type RunCli } from "../host-command.ts";
import { glabFailure, glabWords } from "./glab-failure.ts";

type SignIn = { kind: "signed-in" } | { kind: "refused"; unavailable: PrUnavailable };

export async function glabSignIn(run: RunCli, host: string): Promise<SignIn> {
  let stdout: string;
  try {
    stdout = await run("glab", ["auth", "status", "--hostname", host, "--output", "json"]);
  } catch (error) {
    return refused(whyNot(host, parseHostCommandFailure(error)));
  }
  return entryOf(stdout, host)?.state === "success" ? { kind: "signed-in" } : refused(notSignedIn(host));
}

function whyNot(host: string, failure: HostCommandFailure): PrUnavailable {
  if (failure.code === "ENOENT") return { kind: "persistent", forge: null, reason: `${host} isn't github.com, and glab, the GitLab CLI, isn't installed on the machine running bb: if ${host} is a GitLab, install glab there and run glab auth login --hostname ${host}` };
  if (failure.killed) return { kind: "transient", forge: null, reason: `glab didn't answer whether it is signed in to ${host} on the machine running bb` };
  if (/unknown flag: --output/.test(failure.stderr)) return { kind: "persistent", forge: null, reason: `glab on the machine running bb is older than 1.122, which reading GitLab at ${host} needs: update it there` };
  const entry = entryOf(failure.stdout, host);
  if (entry?.state === "error") return checkFailed(host, entry.error);
  if (NOT_SIGNED_IN.test(failure.stderr)) return notSignedIn(host);
  if (GRANT_REFUSED.test(failure.stderr)) return signInFailed(host);
  return glabFailure(host, failure);
}

const NOT_SIGNED_IN = /has not been authenticated|no GitLab instances have been authenticated/;

const GRANT_REFUSED = /\binvalid_grant\b/;

const REQUEST = /^\s*[A-Za-z]+ \S+: /;

const HTTP_STATUS = /(?:^|[\s(])([1-5]\d\d)(?=[\s)]|$)/;

function checkFailed(host: string, error: string): PrUnavailable {
  const gitlab = glabWords(host);
  if (NOT_SIGNED_IN.test(error)) return notSignedIn(host);
  if (GRANT_REFUSED.test(error)) return signInFailed(host);
  if (connectionFailed(error)) return { kind: "transient", forge: "gitlab", reason: gitlab.unreachable };
  if (error.includes("glab auth login")) return signInFailed(host);
  const response = error.replace(REQUEST, "");
  const status = Number(HTTP_STATUS.exec(response)?.[1] ?? 0);
  if (status === 429 || /rate limit/i.test(response)) return { kind: "transient", forge: "gitlab", reason: gitlab.rateLimited };
  if (status === 401) return { kind: "persistent", forge: "gitlab", reason: gitlab.rejected };
  return { kind: "transient", forge: "gitlab", reason: gitlab.unexplained(firstLine(error) ?? "its check of the sign-in failed with no message") };
}

const signInFailed = (host: string): PrUnavailable => ({ kind: "persistent", forge: "gitlab", reason: `glab's sign-in to ${host} failed on the machine running bb: run glab auth login --hostname ${host} there` });

const notSignedIn = (host: string): PrUnavailable => ({
  kind: "persistent",
  forge: null,
  reason: `${host} isn't github.com, and glab on the machine running bb isn't signed in to it: if it is a GitLab, run glab auth login --hostname ${host} there`,
});

const refused = (unavailable: PrUnavailable): SignIn => ({ kind: "refused", unavailable });

const statusSchema = z.object({ hosts: z.array(z.object({ host: z.string(), state: z.string(), error: z.string().catch("") })) });

function entryOf(stdout: string, host: string) {
  const parsed = statusSchema.safeParse(jsonOrNull(stdout));
  return parsed.success ? parsed.data.hosts.find((entry) => entry.host.toLowerCase() === host) : undefined;
}
