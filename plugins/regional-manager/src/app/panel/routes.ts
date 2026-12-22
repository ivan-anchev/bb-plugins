import { parseIssueSubPath, type IssueLink } from "../../model/issue/link/issue-link.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";

export const PANEL_ID = "regional-managers";
export const NEW_SUBPATH = "new";
const MANAGER_SEGMENT = "board";

type PanelPage = { kind: "list" } | { kind: "new" } | { kind: "manager"; coordinatorId: CoordinatorId } | { kind: "issue"; link: IssueLink };

export function pageOf(subPath: string): PanelPage {
  if (subPath === NEW_SUBPATH) return { kind: "new" };
  const link = parseIssueSubPath(subPath);
  if (link !== null) return { kind: "issue", link };
  const [segment, id, ...rest] = subPath.split("/");
  const coordinatorId = coordinatorIdSchema.safeParse(id);
  if (segment === MANAGER_SEGMENT && rest.length === 0 && coordinatorId.success) return { kind: "manager", coordinatorId: coordinatorId.data };
  return { kind: "list" };
}

export const managerSubPath = (id: CoordinatorId): string => `${MANAGER_SEGMENT}/${id}`;
