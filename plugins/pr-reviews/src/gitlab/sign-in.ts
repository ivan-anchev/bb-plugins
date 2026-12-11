// Whether a host is a GitLab the plugin reads: glab on the machine running bb is signed in to it.
// glab's own sign-in is the one authority, so there is no setting and no probe: `auth status
// --hostname H` refuses a host missing from glab's config before any request, so no request goes to
// a host the reader didn't sign in to. glab 1.122 and later prints {"hosts":[{host, state, error}]}
// on stdout, exiting 0 when signed in, and 1 with the JSON still on stdout when its check failed.
import { z } from "zod";
import { firstLine, jsonOrNull, parseHostCommandFailure, runHostCommand, type HostCommandFailure } from "../forge/host-command.ts";
import { glabRefusalFor } from "./glab-refusal.ts";

/** glab is signed in to the host; it isn't, or glab isn't installed, which stays quiet; or its check of the sign-in failed, in its words. */
export type HostSignIn = { kind: "signed-in" } | { kind: "none" } | { kind: "unreadable"; message: string };

// why remembered for the plugin's life: a signed-in host stays GitLab, and asking each sidebar read
// would spawn glab once per project. Only a sign-in is kept, so a host signed in later is seen at
// the next read. why the promise: two projects on one host, read together, share one ask.
const asked = new Map<string, Promise<HostSignIn>>();

/** Asks glab, once while it stays signed in, whether it is signed in to `host`. */
export function glabSignIn(host: string): Promise<HostSignIn> {
  const known = asked.get(host);
  if (known !== undefined) return known;
  const ask = askGlab(host);
  asked.set(host, ask);
  void ask.then((signIn) => {
    if (signIn.kind !== "signed-in") asked.delete(host);
  });
  return ask;
}

async function askGlab(host: string): Promise<HostSignIn> {
  try {
    return fromAnswer(host, await runHostCommand("glab", ["auth", "status", "--hostname", host, "--output", "json"]));
  } catch (error) {
    return fromFailure(host, parseHostCommandFailure(error));
  }
}

// glab's words for a host it has no sign-in for, or for having none at all.
const NOT_SIGNED_IN = /has not been authenticated|no GitLab instances have been authenticated/;

const NONE: HostSignIn = { kind: "none" };

function fromFailure(host: string, failure: HostCommandFailure): HostSignIn {
  if (failure.code === "ENOENT" || NOT_SIGNED_IN.test(failure.stdout) || NOT_SIGNED_IN.test(failure.stderr)) return NONE;
  if (entryOf(failure.stdout, host) !== undefined) return fromAnswer(host, failure.stdout);
  return { kind: "unreadable", message: glabRefusalFor(failure).message };
}

function fromAnswer(host: string, stdout: string): HostSignIn {
  const entry = entryOf(stdout, host);
  if (entry?.state === "success") return { kind: "signed-in" };
  if (entry !== undefined && NOT_SIGNED_IN.test(entry.error)) return NONE;
  const said = firstLine(entry?.error ?? "") ?? "it gave no reason";
  return { kind: "unreadable", message: `glab couldn't check its sign-in to ${host}: ${said}` };
}

const statusSchema = z.object({ hosts: z.array(z.object({ host: z.string(), state: z.string(), error: z.string().catch("") })) });

/** The asked host's entry in glab's JSON; undefined when there is none, or the output isn't that JSON. */
function entryOf(stdout: string, host: string) {
  const parsed = statusSchema.safeParse(jsonOrNull(stdout));
  return parsed.success ? parsed.data.hosts.find((entry) => entry.host.toLowerCase() === host) : undefined;
}
