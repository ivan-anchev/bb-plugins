import type { Board, IssueRow } from "../../contract.ts";
import type { Handed } from "../../model/agent/handoff.ts";
import { needsYou } from "../../model/board/board-groups.ts";
import type { DiffStat } from "../../model/changes/diff-stat.ts";
import { openIssues, type OpenIssues } from "../../model/board/open-issues.ts";
import { warnedFileCount } from "../../model/inbox/own-tree.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { readBoard, type FactsBb, type FactsStore, type IssueRead } from "../issues/views/issue-facts.ts";
import type { Store } from "../store/store.ts";

type BoardStore = FactsStore & Pick<Store, "verifies" | "lastOwnTreeEvent">;

const rowOf = ({ view, agent, threadId, environmentId, record }: IssueRead): IssueRow => ({
  id: view.issue.id,
  kind: view.issue.kind,
  parentId: view.issue.parentId,
  subIssues: view.subIssues,
  blockedBy: view.blockedBy.map(({ id }) => id),
  blocks: view.blocks.map(({ id }) => id),
  title: view.issue.title,
  status: view.status,
  needsYou: view.needsYou,
  headline: view.headline,
  agent: agent === null ? null : { id: agent.id, threadId, environmentId },
  pr: view.pr,
  changesAtHandoff: lastDoneChanges(record),
  jira: view.issue.jira,
});

const lastDoneChanges = (record: readonly Handed[]): DiffStat | null => record.flatMap(({ handoff }) => (handoff.status === "done" && handoff.changes !== null ? [handoff.changes] : [])).at(-1) ?? null;

export function createBoard(bb: FactsBb, store: BoardStore) {
  function prUnavailable(id: CoordinatorId, reads: readonly IssueRead[]): Board["prUnavailable"] {
    for (const { view, branch } of reads) {
      if (view.issue.closed !== null || branch === null) continue;
      const unavailable = store.prOfBranch(id, branch)?.unavailable ?? null;
      if (unavailable !== null) return { forge: unavailable.forge, reason: unavailable.reason };
    }
    return null;
  }

  function ownEdits(id: CoordinatorId): Board["ownEdits"] {
    const last = store.lastOwnTreeEvent(id);
    const fileCount = warnedFileCount(last?.event ?? null);
    return last === null || fileCount === 0 ? null : { fileCount, at: last.at };
  }

  return {
    issues: (id: CoordinatorId): ReturnType<typeof readBoard> => readBoard(bb, store, id),

    async read(id: CoordinatorId): Promise<Board> {
      const { reads, decisions } = await readBoard(bb, store, id);
      return {
        verify: store.verifies(id),
        ownEdits: ownEdits(id),
        prUnavailable: prUnavailable(id, reads),
        decisions: decisions.map(({ askedBy, ...shown }) => shown),
        issues: reads.map(rowOf),
      };
    },

    async needsYou(id: CoordinatorId): Promise<number> {
      const { reads } = await readBoard(bb, store, id);
      return needsYou(reads.map(({ view }) => view));
    },

    async openIssues(id: CoordinatorId): Promise<OpenIssues> {
      const { reads, decisions } = await readBoard(bb, store, id);
      return openIssues(decisions, reads.map(rowOf));
    },
  };
}

export type BoardReader = ReturnType<typeof createBoard>;
