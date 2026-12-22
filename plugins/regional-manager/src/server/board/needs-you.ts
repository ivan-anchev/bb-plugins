import { needsYou } from "../../model/board/board-groups.ts";
import type { IssueView } from "../../model/issue/status.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { ViewWatch } from "../issues/views/view-watch.ts";
import type { Store } from "../store/store.ts";

type Deps = { store: Pick<Store, "needsYou" | "countNeedsYou">; watch: Pick<ViewWatch, "changed" | "current">; publish(id: CoordinatorId): void };

export type NeedsYouCounts = ReturnType<typeof needsYouCounts>;

export function needsYouCounts({ store, watch, publish }: Deps) {
  return {
    observed(id: CoordinatorId, views: readonly IssueView[]): void {
      if (store.countNeedsYou(id, needsYou(views))) publish(id);
    },

    async count(id: CoordinatorId): Promise<number> {
      if (store.needsYou(id) === null) watch.changed(id);
      await watch.current(id);
      const count = store.needsYou(id);
      if (count === null) throw new Error(`${id}'s issues were never read`);
      return count;
    },
  };
}
