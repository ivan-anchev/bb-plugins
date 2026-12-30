import { Markdown, useBbNavigate, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useId, useRef, useState, type MouseEvent } from "react";
import type { ChatNotes } from "../../contract.ts";

type Work = ChatNotes["work"];
type InMessage = PluginMessageDirectiveProps["message"];

export function WorkMarkdown({ content, work, message }: { content: string; work: Work; message: InMessage }) {
  const openFileLink = useFileLinkOpener(work);
  return (
    <div className="rmi-notes-markdown" onClickCapture={openFileLink}>
      <Markdown
        content={content}
        experimental_message={{ id: message.id, threadId: work.threadId, turnId: null, projectId: work.projectId }}
        experimental_document={{ threadId: work.threadId, rootPath: work.storageRootPath, target: { kind: "thread-storage", threadId: work.threadId, path: NOTE_DOCUMENT } }}
      />
    </div>
  );
}

export function useFold() {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const body = useId();
  return { open, row, body, toggle: () => setOpen(!open), focusRow: () => row.current?.focus() };
}

const NOTE_DOCUMENT = "details.md";

function useFileLinkOpener(work: Work) {
  const navigate = useBbNavigate();
  return (event: MouseEvent<HTMLElement>) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const path = link instanceof HTMLAnchorElement ? hostPathOf(new URL(link.href), event, work) : null;
    if (path === null) return;
    event.preventDefault();
    event.stopPropagation();
    navigate.experimental_openFilePreview({ target: { kind: "host", hostId: work.hostId, path }, location: null });
  };
}

function hostPathOf(url: URL, press: MouseEvent<HTMLElement>, work: Work): string | null {
  if (url.protocol === "file:") return localFilePath(url);
  return isPlainPress(press) && url.origin === window.location.origin ? workStorageFilePath(url.pathname, work) : null;
}

function localFilePath(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  if (url.host !== "") return `//${url.host}${path}`;
  return /^\/[A-Za-z]:\//u.test(path) ? path.slice(1) : path;
}

function workStorageFilePath(pathname: string, { threadId, storageRootPath }: Work): string | null {
  const served = `/api/v1/threads/${encodeURIComponent(threadId)}/thread-storage/files/`;
  if (!pathname.startsWith(served)) return null;
  return [storageRootPath, ...pathname.slice(served.length).split("/").map(decodeURIComponent)].join("/");
}

const isPlainPress = (press: MouseEvent<HTMLElement>): boolean => press.button === 0 && !press.altKey && !press.ctrlKey && !press.metaKey && !press.shiftKey;
