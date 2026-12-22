import { needsYou } from "../../model/board/board-groups.ts";
import type { IssueView } from "../../model/issue/status.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { ViewWatch } from "../issues/views/view-watch.ts";

type Deps = { current: ViewWatch["current"]; publish(id: CoordinatorId): void };

export type NeedsYouCounts = ReturnType<typeof needsYouCounts>;

export function needsYouCounts({ current, publish }: Deps) {
  const counted = new Map<CoordinatorId, number>();

  return {
    observed(id: CoordinatorId, views: readonly IssueView[]): void {
      const count = needsYou(views);
      if (counted.get(id) === count) return;
      counted.set(id, count);
      publish(id);
    },

    async count(id: CoordinatorId): Promise<number> {
      await current(id);
      return counted.get(id) ?? 0;
    },

    forget(id: CoordinatorId): void {
      counted.delete(id);
    },
  };
}
