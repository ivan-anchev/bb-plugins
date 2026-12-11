// The sidebar's read of every forge: the bb projects grouped by where their PRs are read, GitHub
// as one, each GitLab host on its own, and each group's inbox read through the forge seam. A GitLab
// host whose read fails lists its projects as unreadable, with its refusal's words, so the other
// rows still show; a failed GitHub read fails the sidebar, as it always has.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { ForgeProject, UnreadableProject } from "../contract.ts";
import { forgeFor } from "../forge/forge.ts";
import type { FoundPr, ForgePr } from "../forge/pr.ts";
import { parseRepo, type Repo } from "../forge/repo.ts";

type InboxRead = { found: FoundPr[]; stackMates: ForgePr[]; unreadable: UnreadableProject[] };

/** Every forge's inbox for `projects` at `now` (epoch ms). */
export async function readInboxes(projects: ForgeProject[], now: number): Promise<InboxRead> {
  const reads = await Promise.all(groupsOf(projects).map((group) => readGroup(group, now)));
  return {
    found: reads.flatMap((read) => read.found),
    stackMates: reads.flatMap((read) => read.stackMates),
    unreadable: reads.flatMap((read) => read.unreadable),
  };
}

/** Projects whose PRs one read finds: `repo` is any one of theirs, and names the forge. */
type Group = { repo: Repo; projects: ForgeProject[] };

function groupsOf(projects: ForgeProject[]): Group[] {
  const groups = new Map<string, Group>();
  for (const project of projects) {
    const key = groupKey(project.repo);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { repo: project.repo, projects: [project] });
    else group.projects.push(project);
  }
  return [...groups.values()];
}

function groupKey(repo: Repo): string {
  const parts = parseRepo(repo);
  return parts.forge === "github" ? "github" : `gitlab:${parts.host}`;
}

function readGroup({ repo, projects }: Group, now: number): Promise<InboxRead> {
  const repos = [...new Set(projects.map((project) => project.repo))];
  const read = forgeFor(repo).readInbox(repos, now).then((found): InboxRead => ({ ...found, unreadable: [] }));
  if (parseRepo(repo).forge === "github") return read;
  return read.catch((error: unknown): InboxRead => {
    if (!(error instanceof Refusal)) throw error;
    return { found: [], stackMates: [], unreadable: projects.map(({ id, name }) => ({ id, name, message: error.message })) };
  });
}
