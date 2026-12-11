// A bb project's repo: on github.com, or on a GitLab host glab is signed in to. bb records a
// project's remote when the project is created, so a project created before its `origin` existed
// has none; for those, read `origin` from the project's default checkout.
import { githubRepoOf } from "../../github/repo.ts";
import { glabSignIn } from "../../gitlab/sign-in.ts";
import { firstLine, parseHostCommandFailure, runHostCommand } from "../host-command.ts";
import { repoSchema, type Repo } from "../repo.ts";
import { GITHUB_HOST, parseRemote, type Remote } from "./remote.ts";

/** The fields of a bb project this module reads. */
interface BbProject {
  gitRemoteUrl: string | null;
  sources: readonly { path: string; isDefault: boolean }[];
}

/** What a project's remote says about its repo. */
export type ProjectRepo =
  | { kind: "github"; repo: Repo }
  | { kind: "gitlab"; repo: Repo }
  /** No remote, or a remote on neither: another host, or a host glab isn't signed in to. */
  | { kind: "none" }
  /** Reading the checkout's `origin`, or glab's check of its sign-in to the host, failed. */
  | { kind: "unreadable"; message: string };

const NONE: ProjectRepo = { kind: "none" };

export async function projectRepo(project: BbProject): Promise<ProjectRepo> {
  if (project.gitRemoteUrl !== null) return fromRemote(project.gitRemoteUrl);
  const checkout = project.sources.find((source) => source.isDefault);
  return checkout === undefined ? NONE : checkoutRepo(checkout.path);
}

const checkoutRepo = (path: string): Promise<ProjectRepo> =>
  runHostCommand("git", ["-C", path, "remote", "get-url", "origin"]).then(fromRemote, fromGitFailure);

// why github.com never asks glab: it is GitHub's. why an http(s) remote that names a port is
// neither: glab's host is a bare name, and the remote's port would be dropped from the requests.
async function fromRemote(remoteUrl: string): Promise<ProjectRepo> {
  const remote = parseRemote(remoteUrl);
  if (remote === null) return NONE;
  if (remote.host === GITHUB_HOST) {
    const repo = githubRepoOf(remote);
    return repo === null ? NONE : { kind: "github", repo };
  }
  return remote.httpPort ? NONE : gitlabProject(remote);
}

// why the key first: a host no key can name (as one with `_`) is no project the plugin reads, so glab isn't asked.
async function gitlabProject({ host, path }: Remote): Promise<ProjectRepo> {
  const key = repoSchema.safeParse(`gitlab:${host}/${path}`);
  if (!key.success) return NONE;
  const signIn = await glabSignIn(host);
  switch (signIn.kind) {
    case "signed-in":
      return { kind: "gitlab", repo: key.data };
    case "none":
      return NONE;
    case "unreadable":
      return signIn;
  }
}

// The failures that mean there is no origin to read: the checkout's path is gone, it is not a
// git repository, or it has no `origin` remote. Anything else (git missing, a timeout, a
// broken config, a permission error) is reported rather than read as absence.
const NO_ORIGIN = [
  /^fatal: cannot change to '.*': No such file or directory$/m,
  /^fatal: not a git repository/m,
  /^error: No such remote 'origin'$/m,
];

function fromGitFailure(error: unknown): ProjectRepo {
  const { code, stderr } = parseHostCommandFailure(error);
  if (NO_ORIGIN.some((pattern) => pattern.test(stderr))) return NONE;
  if (code === "ENOENT") return { kind: "unreadable", message: "PR Reviews needs git. Install it and make sure it is on your PATH." };
  return { kind: "unreadable", message: firstLine(stderr) ?? "git could not read the checkout's origin." };
}
