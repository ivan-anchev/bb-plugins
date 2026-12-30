import "./changes.css";
import { experimental_useRpcQuery as useRpcQuery, type ExperimentalThreadTabProps, type JsonValue } from "@get-bb/plugin-sdk/app";
import { useMemo, type ReactNode } from "react";
import type { IssueRow } from "../../contract.ts";
import type { DiffStat } from "../../model/changes/diff-stat.ts";
import { filesInput, filesReadSchema, GIT_PLUGIN, gitPlugin, patchKey, type ChangedFile, type ChangesTarget } from "../../model/changes/git-plugin.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { prFilesUrl, prName } from "../../model/verdict/pr.ts";
import { DiscloseGlyph } from "../board/issue-tab/detail/disclose-glyph.tsx";
import { useBoardIssue } from "../board/use-board-issue.ts";
import { useCoordinatorOfThread, useIsManagerThread } from "../profile/use-manager.ts";
import { ReadFailure } from "../ui/read-failure.tsx";
import { TabPage } from "../ui/tab-page.tsx";
import { changesWords, DiffCounts } from "./diff-counts.tsx";
import { FileDiff } from "./file-diff.tsx";
import { useLiveChanges } from "./live-changes.ts";
import { CHANGES_TAB, changesTabParamsSchema, useFileTarget, useShowFile } from "./open-changes.ts";

export const changesTab = {
  ...CHANGES_TAB,
  title: "Changes",
  icon: "FileDiff",
  layout: "flush",
  component: ChangesTab,
  useVisible: useIsManagerThread,
} as const;

function ChangesTab({ threadId, params }: ExperimentalThreadTabProps & { params: JsonValue | null }) {
  const { read, coordinator } = useCoordinatorOfThread(threadId);
  const opened = changesTabParamsSchema.safeParse(params);
  return (
    <TabPage>
      {!opened.success && <Note>Open an issue's changes from its tab.</Note>}
      {opened.success && read.error !== null && coordinator === null && <ReadFailure onRetry={() => void read.refetch()}>Could not read {opened.data.issueId}: {read.error.message}</ReadFailure>}
      {opened.success && coordinator !== null && <ChangesPage key={coordinator.id} coordinatorId={coordinator.id} issueId={opened.data.issueId} />}
    </TabPage>
  );
}

function ChangesPage({ coordinatorId, issueId }: { coordinatorId: CoordinatorId; issueId: IssueId }) {
  const { read, issues, issue } = useBoardIssue(coordinatorId, issueId);
  return (
    <>
      {read.error !== null && <ReadFailure onRetry={() => void read.refetch()}>Could not read {issueId}: {read.error.message}</ReadFailure>}
      {issues === undefined && read.error === null && <Note>Loading {issueId}…</Note>}
      {issues !== undefined && issue === undefined && <Note>This regional manager has no issue {issueId}.</Note>}
      {issue !== undefined && <IssueChanges coordinatorId={coordinatorId} issue={issue} />}
    </>
  );
}

function IssueChanges({ coordinatorId, issue }: { coordinatorId: CoordinatorId; issue: IssueRow }) {
  const { live, retry } = useLiveChanges(issue.agent?.environmentId ?? null);
  switch (live.kind) {
    case "loading":
      return <Note>Reading {issue.id}'s changes…</Note>;
    case "unreadable":
      return <Unreadable issue={issue} reason={live.reason} onRetry={retry} />;
    case "read":
      return <ChangedFiles coordinatorId={coordinatorId} issueId={issue.id} environmentId={live.environmentId} target={live.target} inAll={live.stat} />;
    default:
      return live satisfies never;
  }
}

function Unreadable({ issue, reason, onRetry }: { issue: IssueRow; reason: string; onRetry(): void }) {
  return (
    <>
      <ReadFailure onRetry={onRetry}>
        Could not read {issue.id}'s environment: {reason}
      </ReadFailure>
      {issue.pr !== null && (
        <p className="rmi-changes-gone">
          Its changes are on {prName(issue.pr)}.{" "}
          <a href={prFilesUrl(issue.pr)} target="_blank" rel="noreferrer">
            Open {prName(issue.pr)}'s files
          </a>
        </p>
      )}
      {issue.pr === null && issue.changesAtHandoff !== null && (
        <p className="rmi-changes-gone">
          At its last done handoff: <DiffCounts stat={issue.changesAtHandoff} />
        </p>
      )}
    </>
  );
}

type ChangedFilesProps = { coordinatorId: CoordinatorId; issueId: IssueId; environmentId: string; target: ChangesTarget; inAll: DiffStat | null };

function ChangedFiles({ coordinatorId, issueId, environmentId, target, inAll }: ChangedFilesProps) {
  const read = useRpcQuery({ pluginId: GIT_PLUGIN, contract: gitPlugin, method: "files", input: filesInput(environmentId, target) });
  const parsed = useMemo(() => (read.data === undefined ? undefined : filesReadSchema.safeParse(read.data)), [read.data]);
  const fileTarget = useFileTarget(coordinatorId, issueId);
  const failure = read.error !== null && <ReadFailure onRetry={() => void read.refetch()}>Could not read {issueId}'s changes: {read.error.message}</ReadFailure>;
  if (parsed === undefined) return failure || <Note>Reading {issueId}'s changes…</Note>;
  if (!parsed.success) return <Note>bb's git plugin listed {issueId}'s changes in a shape this plugin can't read.</Note>;
  const listed = parsed.data;
  switch (listed.outcome) {
    case "available": {
      const initial = new Map(listed.initialPatches.map((patch) => [patch.path, patch]));
      return (
        <>
          {failure}
          <FilesHead coordinatorId={coordinatorId} issueId={issueId} files={listed.files} truncated={listed.truncated} inAll={inAll} />
          {listed.files.map((file) => (
            <FileDiff key={file.path} file={file} patchKey={patchKey(environmentId, target, file)} initial={initial.get(file.path) ?? null} targeted={fileTarget?.path === file.path ? fileTarget.sequence : null} />
          ))}
        </>
      );
    }
    case "not_applicable":
      return <Note>{issueId}'s environment is not a git repository.</Note>;
    case "unavailable":
      return <ReadFailure onRetry={() => void read.refetch()}>Could not read {issueId}'s changes: {listed.failure.message}</ReadFailure>;
    case "unreadable":
      return <Note>bb's git plugin answered "{listed.answered}" for {issueId}'s changes, which this plugin can't read.</Note>;
    default:
      return listed satisfies never;
  }
}

type FilesHeadProps = { coordinatorId: CoordinatorId; issueId: IssueId; files: readonly ChangedFile[]; truncated: boolean; inAll: DiffStat | null };

function FilesHead({ coordinatorId, issueId, files, truncated, inAll }: FilesHeadProps) {
  const showFile = useShowFile(coordinatorId, issueId);
  const stat = { fileCount: files.length, additions: sum(files, "additions"), deletions: sum(files, "deletions") };
  return (
    <header className="rmi-changes-head">
      <h2>{files.length === 0 ? `${issueId} has no changes` : `${issueId} changes`}</h2>
      {files.length > 0 && <DiffCounts stat={stat} />}
      {truncated && (
        <p className="rmi-changes-note">
          bb's git plugin listed only the first {files.length} files, counted here.{inAll !== null && ` In all, its environment has ${changesWords(inAll)}.`}
        </p>
      )}
      {files.length > 0 && (
        <details className="rmi-report-fold rmi-changes-index">
          <summary>
            <DiscloseGlyph />
            Files
          </summary>
          <ol>
            {files.map(({ path }) => (
              <li key={path}>
                <button type="button" onClick={() => showFile(path)}>
                  {path}
                </button>
              </li>
            ))}
          </ol>
        </details>
      )}
    </header>
  );
}

const sum = (files: readonly ChangedFile[], field: "additions" | "deletions"): number => files.reduce((total, file) => total + file[field], 0);

const Note = ({ children }: { children: ReactNode }) => <p className="rmi-changes-note">{children}</p>;
