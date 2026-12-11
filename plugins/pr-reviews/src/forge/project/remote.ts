// A git remote's host and project path. Copied from regional-manager's
// src/server/watch/locate.ts (parseRemote and its helpers), as plugins can't import each other:
// change both together.

/** A remote as parsed: its host, lower case, and its project path; `httpPort`: an http(s) remote names a port. */
export type Remote = { host: string; path: string; httpPort: boolean };

export const GITHUB_HOST = "github.com";

// scp-like, as git writes it: [user@]host:path, with no scheme.
const SCP = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/;
const SCHEMES = new Set(["ssh:", "git:", "http:", "https:"]);
// A project path on either forge: two or more segments of letters, digits, `_`, `-` and `.`.
const PROJECT_PATH = /^[\w.-]+(?:\/[\w.-]+)+$/;

/**
 * The host and project path of a remote: scp-like, ssh://, git:// or http(s)://. An ssh port is
 * dropped, as gh and glab drop it; userinfo is dropped; `.git` and slashes at either end are
 * dropped. null: not a remote the plugin can read.
 */
export function parseRemote(remoteUrl: string): Remote | null {
  const text = remoteUrl.trim();
  const scp = text.includes("://") ? null : SCP.exec(text);
  if (scp !== null) return remoteOf(scp[1] ?? "", scp[2] ?? "", false);
  const url = URL.parse(text);
  if (url === null || !SCHEMES.has(url.protocol)) return null;
  return remoteOf(url.hostname, url.pathname, url.protocol.startsWith("http") && namesPort(text));
}

// A URL's authority: what lies between `scheme://` and the path.
const AUTHORITY = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i;

/**
 * Whether a URL's authority names a port, the scheme's default included. why not URL's `port`: it
 * drops a port that is the scheme's default, as https on 443, which the remote still names.
 */
function namesPort(text: string): boolean {
  const authority = AUTHORITY.exec(text)?.[1] ?? "";
  const hostAndPort = authority.slice(authority.lastIndexOf("@") + 1);
  // why past a bracket: an IPv6 host holds colons of its own.
  const afterHost = hostAndPort.startsWith("[") ? hostAndPort.slice(hostAndPort.indexOf("]") + 1) : hostAndPort;
  return afterHost.includes(":");
}

function remoteOf(host: string, rawPath: string, httpPort: boolean): Remote | null {
  const path = rawPath.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  return host !== "" && PROJECT_PATH.test(path) ? { host: host.toLowerCase(), path, httpPort } : null;
}
