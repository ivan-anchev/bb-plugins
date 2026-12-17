// A manager's note in its chat: bb hands the plugin each `::rm-notes{ids="…"}` line of a manager's
// message (model/chat/note.ts messageMarkdown), and this draws it under the message's first
// paragraph, which is the note's summary: its picture shown open, then its details folded under one
// quiet row, "Details · 2 min read", that opens them in place, with Copy for their Markdown at their
// foot (bb's Copy on the message copies only the summary). Every word but the row's is the manager's.
//
// The picture and the details are drawn by bb's own Markdown, as a chat message is, as a message of
// the work thread the manager wrote them in. why: an ::inline-vis file in its thread storage resolves
// only against the message's thread, and the chat, on the plugin's desk, has no storage of its own;
// tables, Mermaid, images and issue links draw as they do anywhere bb draws a message. A local file
// link bb draws as a `file://` anchor that opens nothing in a message, so a press on one opens the
// file in bb's preview, from the work thread's host.
import "./notes.css";
import { experimental_copyToClipboard, experimental_Icon as Icon, experimental_useRpcQuery, Markdown, useBbNavigate, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { coordinatorContract as contract, type ChatNotes } from "../../contract.ts";
import { idsOfDirective, NOTES_DIRECTIVE, readingMinutes } from "../../model/chat/note.ts";
import { Unfold } from "../ui/motion/unfold.tsx";
import { ReadFailure } from "../ui/read-failure.tsx";
import { useKeptInView } from "./kept-in-view.ts";

export const notesDirective = { id: NOTES_DIRECTIVE, component: MessageNotes };

type Work = ChatNotes["work"];
type ShownNote = ChatNotes["notes"][number];
/** The chat message the directive is in, as bb hands it. */
type InMessage = PluginMessageDirectiveProps["message"];

function MessageNotes({ attributes, message }: PluginMessageDirectiveProps) {
  const read = experimental_useRpcQuery({ contract, method: "chatNotes", input: { ids: idsOfDirective(attributes.ids) } });
  if (read.error !== null) return <ReadFailure onRetry={() => void read.refetch()}>Could not read this message's details: {read.error.message}</ReadFailure>;
  if (read.data === undefined) return <PendingRow />;
  // why nothing: the manager is gone, and its notes with it.
  if (read.data === null) return null;
  const { work, notes } = read.data;
  return (
    <div className="rmi-notes">
      {notes.map((note) => (
        <OneNote key={note.id} note={note} work={work} message={message} />
      ))}
    </div>
  );
}

/** A note under its summary: its picture shown open, then its details, folded. */
function OneNote({ note, work, message }: { note: ShownNote; work: Work; message: InMessage }) {
  return (
    <>
      {note.visual !== null && <WorkMarkdown content={note.visual} work={work} message={message} />}
      {note.details !== null && <Details details={note.details} work={work} message={message} />}
    </>
  );
}

/** The details' row, "Details · 2 min read", and the details it opens in place, under the row where the reader pressed it. */
function Details({ details, work, message }: { details: string; work: Work; message: InMessage }) {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const body = useId();
  const inView = useKeptInView();
  const toggle = () => {
    if (open) inView.release();
    else if (row.current !== null) inView.keep(row.current);
    setOpen(!open);
  };
  return (
    <div className="rmi-notes-details">
      <button ref={row} type="button" className="rmi-notes-row" aria-expanded={open} aria-controls={body} onClick={toggle}>
        <span className="rmi-notes-label">Details</span>
        <span className="rmi-notes-meta">· {readingMinutes(details)} min read</span>
        <Icon name="ChevronDown" className="rmi-notes-chevron" aria-hidden />
      </button>
      <Unfold open={open} id={body} onShutAroundFocus={() => row.current?.focus()}>
        <div className="rmi-notes-open">
          <WorkMarkdown content={details} work={work} message={message} />
          <CopyDetails details={details} />
        </div>
      </Unfold>
    </div>
  );
}

/**
 * Markdown the manager wrote, drawn by bb as a message of its work thread, with its local paths
 * resolved from that thread's storage, and its file links opening in bb's preview.
 */
function WorkMarkdown({ content, work, message }: { content: string; work: Work; message: InMessage }) {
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

/** Copy, at the details' foot: their Markdown as the manager wrote it, its images pointed at their copies; for a moment after, whether it copied. */
function CopyDetails({ details }: { details: string }) {
  const [outcome, setOutcome] = useState<Copied | null>(null);
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(reset.current ?? undefined), []);
  const copy = async () => {
    setOutcome((await experimental_copyToClipboard({ text: details })) ? "copied" : "failed");
    clearTimeout(reset.current ?? undefined);
    reset.current = setTimeout(() => setOutcome(null), SHOWN_FOR_MS);
  };
  const { label, title, icon } = COPY_LOOKS[outcome ?? "idle"];
  return (
    <div className="rmi-notes-foot">
      <button type="button" className="rmi-notes-icon" aria-label={label} title={title} onClick={() => void copy()}>
        <Icon name={icon} aria-hidden />
      </button>
    </div>
  );
}

/** The row while the note is read: its label alone, so the message doesn't jump as the read lands. */
function PendingRow() {
  return (
    <div className="rmi-notes" aria-busy="true">
      <span className="rmi-notes-row" data-pending="">
        <span className="rmi-notes-label">Details</span>
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ layer 2

/** The name the details are drawn under, at the root of the work thread's storage: no file is read from it. */
const NOTE_DOCUMENT = "details.md";
/** How long Copy shows whether it copied. */
const SHOWN_FOR_MS = 1_500;

type Copied = "copied" | "failed";
/** Copy as it reads: ready, just copied, or just failed (bb's clipboard took nothing). */
const COPY_LOOKS: Record<Copied | "idle", { label: string; title: string; icon: string }> = {
  idle: { label: "Copy the details", title: "Copy", icon: "Copy" },
  copied: { label: "Copied the details", title: "Copied", icon: "Check" },
  failed: { label: "Couldn't copy the details", title: "Couldn't copy", icon: "X" },
};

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
