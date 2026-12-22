import { issueTag } from "../../contract.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Store } from "../store/store.ts";

type Deps = { store: Pick<Store, "issueWrites">; invalidate(tags: string[]): void };

export function issueTagPublisher({ store, invalidate }: Deps) {
  const published = new Map<CoordinatorId, ReadonlyMap<IssueId, number>>();

  return {
    publish(coordinatorId: CoordinatorId): void {
      const now = store.issueWrites(coordinatorId);
      const before = published.get(coordinatorId);
      const moved = [...now].filter(([issueId, writes]) => before?.get(issueId) !== writes).map(([issueId]) => issueTag(coordinatorId, issueId));
      published.set(coordinatorId, now);
      if (moved.length > 0) invalidate(moved);
    },

    forget(coordinatorId: CoordinatorId): void {
      published.delete(coordinatorId);
    },
  };
}
