import { needsYou } from "../../model/board/board-groups.ts";
import type { IssueView } from "../../model/issue/status.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { readIssues, type FactsBb, type FactsStore } from "../issues/views/issue-facts.ts";

type Deps = { bb: FactsBb; store: FactsStore; publish(id: CoordinatorId): void };

export type NeedsYouCounts = ReturnType<typeof needsYouCounts>;

export function needsYouCounts({ bb, store, publish }: Deps) {
  const counted = new Map<CoordinatorId, number>();

  return {
    observed(id: CoordinatorId, views: readonly IssueView[]): void {
      const count = needsYou(views);
      if (counted.get(id) === count) return;
      counted.set(id, count);
      publish(id);
    },

    async count(id: CoordinatorId): Promise<number> {
      return counted.get(id) ?? needsYou((await readIssues(bb, store, id)).map(({ view }) => view));
    },

    forget(id: CoordinatorId): void {
      counted.delete(id);
    },
  };
}
