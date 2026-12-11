import { parseRepo, repoSchema, type Repo } from "../forge/repo.ts";

// The remote shapes git writes for github.com:
//   git@github.com:owner/name(.git)
//   ssh://git@github.com/owner/name(.git)
//   https://github.com/owner/name(.git)(/), optionally with user@
const GITHUB_REMOTE = /^(?:git@github\.com:|(?:ssh|https?|git):\/\/(?:[^@/]+@)?github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

/** The `owner/name` of a github.com remote, or null for any other remote. */
export function parseGitHubRepo(remoteUrl: string): Repo | null {
  const match = GITHUB_REMOTE.exec(remoteUrl.trim());
  return match === null ? null : repoSchema.parse(`${match[1]}/${match[2]}`);
}

/** A GitHub key's owner and name. Only forgeFor's GitHub adapter reads GitHub, so a GitLab key here is a bug. */
export function ownerAndName(repo: Repo): { owner: string; name: string } {
  const parts = parseRepo(repo);
  if (parts.forge !== "github") throw new Error(`Not a GitHub repo: ${repo}`);
  return { owner: parts.owner, name: parts.name };
}
