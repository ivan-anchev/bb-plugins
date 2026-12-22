import { experimental_Icon as Icon, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { coordinatorContract as contract, type Board as BoardData } from "../../contract.ts";
import type { BoardDecision } from "../../model/board/board-groups.ts";
import { filesText } from "../../model/inbox/own-tree.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { statusLabel } from "../../model/verdict/pr.ts";
import { ReadFailure } from "../ui/read-failure.tsx";
import { shortTime } from "../ui/time.ts";
import { useAnsweredDraftsDropped } from "./answer-draft.ts";
import { IssueBoard } from "./issue/issue-board.tsx";
import { TopBar } from "./top-bar/top-bar.tsx";

export function Board({ coordinatorId }: { coordinatorId: CoordinatorId }) {
  const read = experimental_useRpcQuery({ contract, method: "board", input: { coordinatorId } });
  const settings = experimental_useRpcQuery({ contract, method: "settings", input: { coordinatorId } });
  useAnsweredDraftsDropped(coordinatorId, read.data?.decisions ?? NO_DECISIONS);
  const data = read.data;
  const showEmptyStatuses = settings.data?.showEmptyStatuses ?? false;
  return (
    <div className="@container flex flex-col gap-6">
      {read.error !== null && <ReadFailure onRetry={() => void read.refetch()}>Could not read the board: {read.error.message}</ReadFailure>}
      {settings.data === undefined && settings.error !== null && <ReadFailure onRetry={() => void settings.refetch()}>Could not read this manager's settings: {settings.error.message}</ReadFailure>}
      {data === undefined && read.error === null && <p className="px-2 text-sm text-muted-foreground">Loading the board…</p>}
      {data !== undefined && (
        <>
          <TopBar coordinatorId={coordinatorId} verify={data.verify} />
          {data.ownEdits !== null && <OwnEdits {...data.ownEdits} />}
          {data.prUnavailable !== null && <PrUnavailable {...data.prUnavailable} />}
          <IssueBoard coordinatorId={coordinatorId} decisions={data.decisions} issues={data.issues} showEmptyStatuses={showEmptyStatuses} />
          {data.issues.length === 0 && <p className="px-2 text-sm text-muted-foreground">No issues yet.</p>}
        </>
      )}
    </div>
  );
}

const NO_DECISIONS: readonly BoardDecision[] = [];

function OwnEdits({ fileCount, at }: NonNullable<BoardData["ownEdits"]>) {
  return (
    <p className="flex items-start gap-2 px-2 text-xs text-muted-foreground">
      <Icon name="AlertTriangle" aria-hidden className="mt-px size-3.5 shrink-0 text-warning-text" />
      <span className="min-w-0">
        <span className="font-medium text-foreground">
          {filesText(fileCount)} changed in the regional manager's own environment
        </span>{" "}
        when its turn ended at <time dateTime={new Date(at).toISOString()}>{shortTime(at)}</time>. Its rules forbid editing project files, so it was told to hand the change to an agent.
      </span>
    </p>
  );
}

function PrUnavailable({ forge, reason }: NonNullable<BoardData["prUnavailable"]>) {
  return (
    <p className="flex items-start gap-2 px-2 text-xs text-muted-foreground">
      <Icon name="AlertTriangle" aria-hidden className="mt-px size-3.5 shrink-0 text-warning-text" />
      <span className="min-w-0">
        <span className="font-medium text-foreground">{statusLabel(forge)}:</span> {reason}. Rows show what was read last.
      </span>
    </p>
  );
}
