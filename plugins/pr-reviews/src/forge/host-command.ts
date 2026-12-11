// Runs a host CLI (gh, git, glab) with no shell and returns its stdout; a failure rejects with
// Node's ExecFileException. A request body goes to the child's stdin, never into its arguments.
import { experimental_execHostFile as execHostFile, experimental_hostToolchain as hostToolchain } from "@get-bb/plugin-sdk/process";
import type { ChildProcess } from "node:child_process";
import { z } from "zod";

export type HostCommand = "gh" | "git" | "glab";

// Keeps the command from ever waiting on a prompt or a pager, and keeps its messages in English
// so callers can classify stderr.
const QUIET_ENV = { GH_PROMPT_DISABLED: "1", GH_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1", LC_ALL: "C" };

// glab reads its settings from the environment before its config, a GLAB_ name first, so these
// outrank anything the user or a checkout set: TLS is always verified, the API is always HTTPS,
// and CI auto-login, which takes its protocol from CI_SERVER_PROTOCOL instead, stays off. The
// rest keep it from prompting, checking for updates or sending telemetry.
const GLAB_ENV = {
  GLAB_SKIP_TLS_VERIFY: "false",
  GLAB_API_PROTOCOL: "https",
  GLAB_ENABLE_CI_AUTOLOGIN: "false",
  GLAB_NO_PROMPT: "1",
  GLAB_CHECK_UPDATE: "false",
  GLAB_SEND_TELEMETRY: "false",
};

/**
 * The command's environment: ours with QUIET_ENV on top, and GLAB_ENV for glab. hostToolchain.environment
 * builds the child's env from its argument alone (adding only PATH and proxies), so without the spread
 * gh and git lose HOME and every config and credential variable, and gh asks for "gh auth login".
 */
export const hostCommandEnvironment = (command: HostCommand) =>
  hostToolchain.environment({ ...process.env, ...QUIET_ENV, ...(command === "glab" ? GLAB_ENV : {}) });

// execHostFile resolves the command on the login-shell PATH, which a GUI-launched bb would
// otherwise lack. `input`: written to the child's stdin, which is then closed.
export async function runHostCommand(command: HostCommand, args: string[], input?: string): Promise<string> {
  const run = execHostFile(command, args, {
    encoding: "utf8",
    env: hostCommandEnvironment(command),
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  if (input !== undefined) writeStdin(run.child, input);
  const { stdout } = await run;
  return stdout;
}

// why the listener: a child that exits before reading its stdin makes the write fail with EPIPE,
// which an unheard stream error would turn into a crash; the exec's rejection carries the cause.
function writeStdin(child: ChildProcess, input: string): void {
  child.stdin?.on("error", () => {}).end(input);
}

// Node's ExecFileException, parsed rather than cast. `code` is the exit code, or a spawn error:
// "ENOENT" when the command is not installed, "E2BIG" when an argument is over the OS's limit.
// `killed`: the timeout stopped it. `stdout` holds what gh read from GitHub's error response.
const failureSchema = z.object({ code: z.unknown(), stdout: z.string().default(""), stderr: z.string().default(""), killed: z.boolean().default(false) });
export type HostCommandFailure = z.infer<typeof failureSchema>;

/** The exit code, output and timeout flag of a runHostCommand rejection. */
export const parseHostCommandFailure = (error: unknown): HostCommandFailure => failureSchema.parse(error);

export const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "");

/** A CLI's output read as JSON; null when it isn't JSON, as when the CLI printed only words. */
export function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
