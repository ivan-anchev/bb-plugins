import { experimental_Diff as Diff, experimental_useRpcKeyedQuery as useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { GIT_PLUGIN, gitPlugin, patchRowSchema, type ChangedFile, type FilePatch } from "../../model/changes/git-plugin.ts";
import { ReadFailure } from "../ui/read-failure.tsx";
import { DiffCounts } from "./diff-counts.tsx";

type FileDiffProps = { file: ChangedFile; patchKey: string; initial: FilePatch | null; targeted: number | null };

const NEARBY = "300px 0px";

export function FileDiff({ file, patchKey, initial, targeted }: FileDiffProps) {
  const [near, setNear] = useState(false);
  const section = useRef<HTMLElement | null>(null);
  const watch = useCallback((node: HTMLElement | null) => {
    section.current = node;
    if (node === null) return;
    const observer = new IntersectionObserver((entries) => entries.some(({ isIntersecting }) => isIntersecting) && setNear(true), { rootMargin: NEARBY });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (targeted === null) return;
    section.current?.scrollIntoView({ block: "start" });
    setNear(true);
  }, [targeted]);
  return (
    <section ref={watch} aria-label={file.path} className="rmi-changes-file" data-targeted={targeted !== null || undefined}>
      <header className="rmi-changes-file-head">
        <span className="rmi-changes-path">{file.previousPath === null || file.previousPath === file.path ? file.path : `${file.previousPath} → ${file.path}`}</span>
        <DiffCounts stat={{ additions: file.additions, deletions: file.deletions, fileCount: 1 }} />
      </header>
      <FileBody file={file} patchKey={patchKey} initial={initial} wanted={near} />
    </section>
  );
}

function FileBody({ file, patchKey, initial, wanted }: { file: ChangedFile; patchKey: string; initial: FilePatch | null; wanted: boolean }) {
  if (file.binary) return <Note>Binary file, not shown.</Note>;
  if (initial !== null) return <PatchView file={file} patch={initial} />;
  if (file.loadMode === "too_large") return <Note>Too large to show here.</Note>;
  if (!wanted) return <Placeholder file={file} />;
  return <LazyPatch file={file} patchKey={patchKey} />;
}

function LazyPatch({ file, patchKey }: { file: ChangedFile; patchKey: string }) {
  const read = useRpcKeyedQuery({ pluginId: GIT_PLUGIN, contract: gitPlugin, method: "patches", keys: [patchKey] });
  const raw = read.data?.[patchKey];
  if (read.error !== null && raw === undefined) return <ReadFailure onRetry={() => void read.refetchKeys([patchKey])}>Could not read {file.path}: {read.error.message}</ReadFailure>;
  if (raw === undefined) return <Placeholder file={file} />;
  const row = patchRowSchema.safeParse(raw);
  if (!row.success) return <Note>bb's git plugin sent this file's patch in a shape this plugin can't read.</Note>;
  switch (row.data.outcome) {
    case "available":
      return <PatchView file={file} patch={row.data.patch} />;
    case "not_applicable":
      return <Note>Its environment is not a git repository.</Note>;
    case "unavailable":
      return <ReadFailure onRetry={() => void read.refetchKeys([patchKey])}>Could not read {file.path}: {row.data.failure.message}</ReadFailure>;
    case "unreadable":
      return <Note>bb's git plugin answered "{row.data.answered}" for this file's patch, which this plugin can't read.</Note>;
    default:
      return row.data satisfies never;
  }
}

function PatchView({ file, patch }: { file: ChangedFile; patch: FilePatch }) {
  return (
    <>
      <Diff patch={patch.patch} path={file.path} className="rmi-changes-diff" />
      {patch.truncated && <Note>bb's git plugin cut this patch short.</Note>}
    </>
  );
}

const PLACEHOLDER_LINES = 40;

const Placeholder = ({ file }: { file: ChangedFile }) => <div aria-hidden className="rmi-changes-placeholder" style={{ height: `${Math.min(file.additions + file.deletions + 1, PLACEHOLDER_LINES) * 1.25}rem` }} />;

const Note = ({ children }: { children: ReactNode }) => <p className="rmi-changes-note">{children}</p>;
