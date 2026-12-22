import { coordinatorIdSchema, type CoordinatorId } from "../../role.ts";
import { issueIdSchema, type IssueId } from "../issue.ts";

export const PANEL_PATH = "regional-managers";

export type IssueLink = { coordinatorId: CoordinatorId; issueId: IssueId };

export const issueLinkMarkdown = (pluginId: string, link: IssueLink): string => `[${link.issueId}](${issueHref(pluginId, link)})`;

export function parseIssueHref(pluginId: string, href: string): IssueLink | null {
  const route = panelRoute(pluginId);
  return href.startsWith(route) ? parseIssueSubPath(href.slice(route.length)) : null;
}

export function parseIssueSubPath(subPath: string): IssueLink | null {
  const [segment, coordinator, issue, ...rest] = subPath.split("/");
  const coordinatorId = coordinatorIdSchema.safeParse(coordinator);
  const issueId = issueIdSchema.safeParse(issue);
  if (segment !== ISSUE_SEGMENT || rest.length > 0 || !coordinatorId.success || !issueId.success) return null;
  return { coordinatorId: coordinatorId.data, issueId: issueId.data };
}

const ISSUE_SEGMENT = "issue";

const issueHref = (pluginId: string, { coordinatorId, issueId }: IssueLink): string => `${panelRoute(pluginId)}${ISSUE_SEGMENT}/${coordinatorId}/${issueId}`;

const panelRoute = (pluginId: string): string => `/plugins/${pluginId}/${PANEL_PATH}/`;
