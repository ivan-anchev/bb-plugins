import { Markdown, useBbNavigate, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useId, useRef, useState, type MouseEvent } from "react";
import type { ChatNotes } from "../../contract.ts";

type Work = ChatNotes["work"];
type InMessage = PluginMessageDirectiveProps["message"];

export function WorkMarkdown({ content, work, message }: { content: string; work: Work; message: InMessage }) {
  const openFileLink = useFileLinkOpener(work.hostId);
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

function useFileLinkOpener(hostId: string) {
  const navigate = useBbNavigate();
  return (event: MouseEvent<HTMLElement>) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (link === null || !link.href.startsWith("file:")) return;
    event.preventDefault();
    event.stopPropagation();
    navigate.experimental_openFilePreview({ target: { kind: "host", hostId, path: hostPath(new URL(link.href)) }, location: null });
  };
}

function hostPath(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  if (url.host !== "") return `//${url.host}${path}`;
  return /^\/[A-Za-z]:\//u.test(path) ? path.slice(1) : path;
}
