// What a manager's note draws of its own Markdown, and how a part of it opens. Its picture, details
// and summary are drawn by bb's own Markdown, as a chat message is, as a message of the work thread
// the manager wrote them in. why: an ::inline-vis file in its thread storage resolves only against
// the message's thread, and the chat, on the plugin's desk, has no storage of its own; tables,
// Mermaid, images and issue links draw as they do anywhere bb draws a message. A local file link bb
// draws as a `file://` anchor that opens nothing in a message, so a press on one opens the file in
// bb's preview, from the work thread's host.
import { Markdown, useBbNavigate, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useId, useRef, useState, type MouseEvent } from "react";
import type { ChatNotes } from "../../contract.ts";

type Work = ChatNotes["work"];
/** The chat message the directive is in, as bb hands it. */
type InMessage = PluginMessageDirectiveProps["message"];

/**
 * Markdown the manager wrote, drawn by bb as a message of its work thread, with its local paths
 * resolved from that thread's storage, and its file links opening in bb's preview.
 */
export function WorkMarkdown({ content, work, message }: { content: string; work: Work; message: InMessage }) {
  const openFileLink = useFileLinkOpener(work.hostId);
  return (
    <div className="rmi-notes-markdown" onClickCapture={openFileLink}>
      <Markdown
        content={content}
        experimental_message={{ id: message.id, threadId: work.threadId, turnId: null, projectId: work.projectId }}
        // why a document at the root of the work thread's storage: a relative path the manager writes there resolves as it does in the work thread.
        experimental_document={{ threadId: work.threadId, rootPath: work.storageRootPath, target: { kind: "thread-storage", threadId: work.threadId, path: NOTE_DOCUMENT } }}
      />
    </div>
  );
}

/**
 * A row that opens what it folds in place, under the row where the reader pressed it: whether it is
 * open, the row to press and focus, the folded part's id, and the press. why it scrolls nothing: the
 * chat's scroll is bb's. bb holds a chat at its latest message, following what grows there, and
 * undoes any scroll it didn't make as it next lays out; anywhere else it holds the top row in place.
 * A row that held itself in place too fought bb every frame, and the chat jumped (BBP-327).
 */
export function useFold() {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const body = useId();
  return { open, row, body, toggle: () => setOpen(!open), focusRow: () => row.current?.focus() };
}

// ------------------------------------------------------------------ layer 2

/** The name the details are drawn under, at the root of the work thread's storage: no file is read from it. */
const NOTE_DOCUMENT = "details.md";

/**
 * A press on a local file link, a `file://` anchor bb's Markdown draws, opens the file in bb's
 * preview, from the work thread's host. why the host's file, not the thread storage's: bb's preview
 * opens a host path and declines a thread-storage target (bb 0.52, BBP-262).
 */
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

/**
 * The host's path a `file://` URL names: `/home/me/a.md` as it is; a drive path, `file:///C:/work/a.md`,
 * as `C:/work/a.md`, without the slash a URL puts before it; a share, `file://server/share/a.md`, as
 * `//server/share/a.md`.
 */
function hostPath(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  if (url.host !== "") return `//${url.host}${path}`;
  return /^\/[A-Za-z]:\//u.test(path) ? path.slice(1) : path;
}
