// Runs a host CLI (gh, git, glab) with no shell and returns its stdout; a failure rejects with
// Node's ExecFileException. A request body goes to the child's stdin, never into its arguments.
import { experimental_execHostFile as execHostFile, experimental_hostToolchain as hostToolchain } from "@get-bb/plugin-sdk/process";
import type { ChildProcess } from "node:child_process";
import { z } from "zod";

// Keeps the command from ever waiting on a prompt or a pager, and keeps its messages in English
// so callers can classify stderr.
const QUIET_ENV = { GH_PROMPT_DISABLED: "1", GH_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1", LC_ALL: "C" };

/**
 * gh's and git's environment: ours with QUIET_ENV on top. hostToolchain.environment builds the
 * child's env from its argument alone (adding only PATH and proxies), so without the spread gh and
 * git lose HOME and every config and credential variable, and gh asks for "gh auth login".
 */
const hostCommandEnvironment = () => hostToolchain.environment({ ...process.env, ...QUIET_ENV });

/** Runs gh or git. glab runs only through runGlab, which binds it to one host. */
export const runHostCommand = (command: "gh" | "git", args: string[], input?: string): Promise<string> => run(command, args, hostCommandEnvironment(), input);

/**
 * Runs `glab <subcommand> --hostname <host> <args>`, bound to `host`. glab reads a setting from the
 * environment before its config, a GLAB_ name first, so these outrank anything the user, a CI job
 * or a checkout set (glab 1.138 internal/config/schema.go): its API requests go to `host` itself,
 * never an api_host elsewhere that would get the host's credentials (GITLAB_API_HOST); TLS is
 * always verified; the API is always HTTPS; and CI auto-login, which takes its protocol from
 * CI_SERVER_PROTOCOL instead, stays off. The rest keep it from prompting, checking for updates or
 * sending telemetry.
 */
export function runGlab(subcommand: readonly string[], host: string, args: readonly string[], input?: string): Promise<string> {
  const env = hostToolchain.environment({
    ...process.env,
    ...QUIET_ENV,
    GITLAB_API_HOST: host,
    GLAB_SKIP_TLS_VERIFY: "false",
    GLAB_API_PROTOCOL: "https",
    GLAB_ENABLE_CI_AUTOLOGIN: "false",
    GLAB_NO_PROMPT: "1",
    GLAB_CHECK_UPDATE: "false",
    GLAB_SEND_TELEMETRY: "false",
  });
  return run("glab", [...subcommand, "--hostname", host, ...args], env, input);
}

// execHostFile resolves the command on the login-shell PATH, which a GUI-launched bb would
// otherwise lack. `input`: written to the child's stdin, which is then closed.
async function run(command: string, args: string[], env: NodeJS.ProcessEnv, input: string | undefined): Promise<string> {
  const child = execHostFile(command, args, { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  if (input !== undefined) writeStdin(child.child, input);
  const { stdout } = await child;
  return stdout;
}

// why the listener: a child that exits before reading its stdin makes the write fail with EPIPE,
// which an unheard stream error would turn into a crash; the exec's rejection carries the cause.
function writeStdin(child: ChildProcess, input: string): void {
  child.stdin?.on("error", () => {}).end(input);
}

// Node's ExecFileException, parsed rather than cast. `code` is the exit code, or Node's error code:
// a spawn error, as "ENOENT" when the command is not installed or "E2BIG" when an argument is over
// the OS's limit, or one from a command that ran, as ERR_CHILD_PROCESS_STDIO_MAXBUFFER for output
// over the limit. `syscall`: the call that failed, "spawn …" when the command never started.
// `killed`: the timeout stopped it. `stdout` holds what gh read from GitHub's error response.
const failureSchema = z.object({ code: z.unknown(), syscall: z.string().default(""), stdout: z.string().default(""), stderr: z.string().default(""), killed: z.boolean().default(false) });
export type HostCommandFailure = z.infer<typeof failureSchema>;

/** The exit code, output and timeout flag of a runHostCommand rejection. */
export const parseHostCommandFailure = (error: unknown): HostCommandFailure => failureSchema.parse(error);

/** Whether the command never started (Node failed to spawn it), so it did nothing. */
export const neverStarted = (failure: HostCommandFailure): boolean => failure.syscall.startsWith("spawn");

/**
 * Whether the command ran to its own exit, so it printed all it had to say: an exit code (a
 * number), and no kill from Node's timeout. One Node stopped, by the timeout or for output over the
 * limit, may have been cut off: a timeout reads `killed` even when the command, told to stop, exits
 * with a code of its own (Node 22), and a signal leaves no code at all.
 */
export const exited = (failure: HostCommandFailure): boolean => typeof failure.code === "number" && !failure.killed;

export const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "");

/** A CLI's output read as JSON; null when it isn't JSON, as when the CLI printed only words. */
export function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
