// The panel's subPath is its only route state: "", "<projectId>", "<projectId>/<number>", or
// "<projectId>/<number>/<forge>", where the forge is the one the link knew the PR is on, so the
// page names the PR in its words before the PR is read. bb hands the panel and the header the same
// percent-encoded subPath.
import { forgeNameSchema, type ForgeName } from "../forge/repo.ts";

export type Route =
  | { kind: "root" }
  | { kind: "project"; projectId: string }
  /** `forge`: null when the link didn't say, as an older one doesn't. */
  | { kind: "pr"; projectId: string; number: number; forge: ForgeName | null };

export const PANEL_ID = "pr-reviews";

export const PANEL_PATH = "prs";

export function parseRoute(subPath: string): Route {
  const [projectId, number, forge] = subPath.split("/").filter(Boolean).map(decodeURIComponent);
  if (projectId === undefined) return { kind: "root" };
  const prNumber = Number(number);
  if (!Number.isInteger(prNumber) || prNumber <= 0) return { kind: "project", projectId };
  return { kind: "pr", projectId, number: prNumber, forge: forgeNameSchema.safeParse(forge).data ?? null };
}

/** Unencoded segments, as useBbNavigate().toPluginPanel expects them. */
export function routeSubPath(route: Exclude<Route, { kind: "root" }>): string {
  if (route.kind === "project") return route.projectId;
  return route.forge === null ? `${route.projectId}/${route.number}` : `${route.projectId}/${route.number}/${route.forge}`;
}
