import type { PrUnavailable } from "../../model/verdict/pr.ts";
import { glabSignIn } from "./gitlab/sign-in.ts";
import type { RunCli } from "./host-command.ts";

export type ForgeRepo = { forge: "github"; host: "github.com"; path: string } | { forge: "gitlab"; host: string; path: string };

export type Located = { kind: "on-forge"; repo: ForgeRepo } | { kind: "off-forge"; unavailable: PrUnavailable } | { kind: "no-remote"; unavailable: PrUnavailable };

type Remote = { host: string; path: string; httpPort: boolean };

const offForge = (reason: string): Located => ({ kind: "off-forge", unavailable: { kind: "persistent", reason, forge: null } });

export function createLocator(run: RunCli) {
  const signedIn = new Set<string>();

  async function locate(remoteUrl: string | null): Promise<Located> {
    if (remoteUrl === null) return { kind: "no-remote", unavailable: { kind: "persistent", reason: "its project has no git remote", forge: null } };
    const remote = parseRemote(remoteUrl);
    if (remote === null) return offForge("its project's git remote isn't one the plugin can read");
    const { host, path, httpPort } = remote;
    if (httpPort) return offForge(`its project's git remote on ${host} names a port, which the plugin doesn't read`);
    if (host === "github.com") return isOwnerName(path) ? { kind: "on-forge", repo: { forge: "github", host, path } } : offForge("its project's git remote on github.com names no owner/name repository");
    if (!signedIn.has(host)) {
      const signIn = await glabSignIn(run, host);
      if (signIn.kind === "refused") return { kind: "off-forge", unavailable: signIn.unavailable };
      signedIn.add(host);
    }
    return { kind: "on-forge", repo: { forge: "gitlab", host, path } };
  }

  return { locate, forget: (host: string): void => void signedIn.delete(host) };
}

const SCP = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/;
const SCHEMES = new Set(["ssh:", "git:", "http:", "https:"]);
const PROJECT_PATH = /^[\w.-]+(?:\/[\w.-]+)+$/;

function parseRemote(remoteUrl: string): Remote | null {
  const text = remoteUrl.trim();
  const scp = text.includes("://") ? null : SCP.exec(text);
  if (scp !== null) return remoteOf(scp[1] ?? "", scp[2] ?? "", false);
  const url = URL.parse(text);
  if (url === null || !SCHEMES.has(url.protocol)) return null;
  return remoteOf(url.hostname, url.pathname, url.protocol.startsWith("http") && namesPort(text));
}

const AUTHORITY = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i;

function namesPort(text: string): boolean {
  const authority = AUTHORITY.exec(text)?.[1] ?? "";
  const hostAndPort = authority.slice(authority.lastIndexOf("@") + 1);
  const afterHost = hostAndPort.startsWith("[") ? hostAndPort.slice(hostAndPort.indexOf("]") + 1) : hostAndPort;
  return afterHost.includes(":");
}

function remoteOf(host: string, rawPath: string, httpPort: boolean): Remote | null {
  const path = rawPath.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  return host !== "" && PROJECT_PATH.test(path) ? { host: host.toLowerCase(), path, httpPort } : null;
}

const isOwnerName = (path: string): boolean => path.split("/").length === 2;
