import { parseRepo, repoSchema, type Repo } from "../forge/repo.ts";
import { GITHUB_HOST, parseRemote, type Remote } from "../forge/project/remote.ts";

/** The `owner/name` of a github.com remote, or null for any other remote. */
export function parseGitHubRepo(remoteUrl: string): Repo | null {
  const remote = parseRemote(remoteUrl);
  return remote === null ? null : githubRepoOf(remote);
}

/** The `owner/name` a parsed remote names on github.com, or null: another host, a port, or a path that isn't owner/name. */
export function githubRepoOf({ host, path, httpPort }: Remote): Repo | null {
  return host === GITHUB_HOST && !httpPort && path.split("/").length === 2 ? repoSchema.parse(path) : null;
}

/** A GitHub key's owner and name. Only forgeFor's GitHub adapter reads GitHub, so a GitLab key here is a bug. */
export function ownerAndName(repo: Repo): { owner: string; name: string } {
  const parts = parseRepo(repo);
  if (parts.forge !== "github") throw new Error(`Not a GitHub repo: ${repo}`);
  return { owner: parts.owner, name: parts.name };
}
