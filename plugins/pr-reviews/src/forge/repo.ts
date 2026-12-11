// A repo key: the one string that names a PR's repo in stored rows, review threads' metadata,
// visits and refresh tags. It has two shapes, which can't be confused:
//   GitHub: `owner/name`, as it always was, so every stored key still reads.
//   GitLab: `gitlab:<host>/<group>/…/<project>`, the host in lower case, then two or more segments.
import { z } from "zod";

const GITLAB_PREFIX = "gitlab:";
const GITHUB_KEY = /^[\w.-]+\/[\w.-]+$/;
const GITLAB_KEY = new RegExp(`^${GITLAB_PREFIX}[a-z0-9.-]+(?:/[\\w.-]+){2,}$`);

// why a brand: a repo key and a project id are both strings; only parsing mints a Repo.
export const repoSchema = z.string().regex(new RegExp(`${GITHUB_KEY.source}|${GITLAB_KEY.source}`)).brand<"Repo">();
export type Repo = z.infer<typeof repoSchema>;

/** A repo key's parts: the forge it is on, and where on it. */
type RepoParts = { forge: "github"; owner: string; name: string } | { forge: "gitlab"; host: string; path: string };

/** The forges a repo can be on. */
export const forgeNameSchema = z.enum(["github", "gitlab"]) satisfies z.ZodType<RepoParts["forge"]>;
export type ForgeName = RepoParts["forge"];

/** The only reader of a key's parts. Each part ends at a `/`, which a Repo has by its schema. */
export function parseRepo(repo: Repo): RepoParts {
  if (repo.startsWith(GITLAB_PREFIX)) {
    const [host, path] = splitAtFirstSlash(repo.slice(GITLAB_PREFIX.length));
    return { forge: "gitlab", host, path };
  }
  const [owner, name] = splitAtFirstSlash(repo);
  return { forge: "github", owner, name };
}

/** The repo's own name, as a row shows it: GitHub's name, or a GitLab project's last path segment. */
export function repoName(repo: Repo): string {
  const parts = parseRepo(repo);
  return parts.forge === "github" ? parts.name : parts.path.slice(parts.path.lastIndexOf("/") + 1);
}

/** The repo as people name it, as its forge writes a reference: GitHub's `owner/name`, or a GitLab project's path. */
export function repoPath(repo: Repo): string {
  const parts = parseRepo(repo);
  return parts.forge === "github" ? repo : parts.path;
}

/** Where the repo's forge serves its pages: GitHub's, or the GitLab host's, always over https. */
export function webOriginOf(repo: Repo): string {
  const parts = parseRepo(repo);
  return parts.forge === "github" ? "https://github.com" : `https://${parts.host}`;
}

function splitAtFirstSlash(text: string): [string, string] {
  const slash = text.indexOf("/");
  return [text.slice(0, slash), text.slice(slash + 1)];
}

/**
 * A repo's identity. GitHub matches owner and name in any case, and a remote need not spell them
 * as GitHub does, so two spellings of one repo compare, key and tag by this.
 */
export const repoKey = (repo: Repo): string => repo.toLowerCase();
