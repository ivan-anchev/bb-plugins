import { experimental_execHostFile as execHostFile, experimental_hostToolchain as hostToolchain } from "@get-bb/plugin-sdk/process";
import { z } from "zod";
import type { Forge, PrUnavailable } from "../../model/verdict/pr.ts";

export type Cli = "gh" | "glab";

export type RunCli = (cli: Cli, args: string[]) => Promise<string>;

const QUIET_ENV: Record<Cli, Record<string, string>> = {
  gh: { GH_PROMPT_DISABLED: "1", GH_PAGER: "cat", NO_COLOR: "1", LC_ALL: "C" },
  glab: { NO_PROMPT: "1", PAGER: "cat", GLAB_CHECK_UPDATE: "false", GLAB_SEND_TELEMETRY: "false", NO_COLOR: "1", LC_ALL: "C" },
};

const hostCommandEnvironment = (cli: Cli) => hostToolchain.environment({ ...process.env, ...QUIET_ENV[cli] });

export const runHostCli: RunCli = async (cli, args) => {
  const { stdout } = await execHostFile(cli, args, {
    encoding: "utf8",
    env: hostCommandEnvironment(cli),
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  return stdout;
};

const failureSchema = z.object({ code: z.unknown(), stdout: z.string().default(""), stderr: z.string().default(""), killed: z.boolean().default(false) });
export type HostCommandFailure = z.infer<typeof failureSchema>;

export const parseHostCommandFailure = (error: unknown): HostCommandFailure => failureSchema.parse(error);

export function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "");

const TRANSPORT = [
  /error connecting to/i,
  /\bEOF\b/,
  /context deadline exceeded|Client\.Timeout exceeded|i\/o timeout|TLS handshake timeout/i,
  /x509:|\btls:/i,
  /dial tcp|connection refused|connection reset|broken pipe|network is unreachable|no route to host/i,
  /no such host|could not resolve host|server misbehaving|temporary failure in name resolution/i,
];

export const connectionFailed = (text: string): boolean => TRANSPORT.some((pattern) => pattern.test(text));

export type CliWords = {
  cli: Cli;
  forge: Forge;
  httpStatus: RegExp;
  notInstalled: string;
  signedOut: string;
  rejected: string;
  unreachable: string;
  rateLimited: string;
  unexplained(said: string): string;
};

export function cliFailure(words: CliWords, { code, stderr, killed }: HostCommandFailure): PrUnavailable {
  const persistent = (reason: string): PrUnavailable => ({ kind: "persistent", reason, forge: words.forge });
  const transient = (reason: string): PrUnavailable => ({ kind: "transient", reason, forge: words.forge });
  if (code === "ENOENT") return persistent(words.notInstalled);
  if (killed || connectionFailed(stderr)) return transient(words.unreachable);
  if (stderr.includes(`${words.cli} auth login`)) return persistent(words.signedOut);
  const status = Number(words.httpStatus.exec(stderr)?.[1] ?? 0);
  if (status === 401) return persistent(words.rejected);
  if (status === 429 || (status === 403 && /rate limit/i.test(stderr))) return transient(words.rateLimited);
  return transient(words.unexplained(firstLine(stderr)?.replace(new RegExp(`^${words.cli}: `), "").trim() ?? `${words.cli} failed with no message (exit ${String(code)})`));
}
