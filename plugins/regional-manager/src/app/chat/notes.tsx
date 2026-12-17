// A manager's note in its chat: bb hands the plugin each `::rm-notes{ids="…"}` line of a manager's
// message (model/chat/note.ts messageMarkdown, model/chat/news/batch.ts), and this draws it under the
// message's first paragraph. One note's first paragraph is its summary: under it, its time when it is
// news, its picture shown open, then its details folded under one quiet row, "Details · 2 min read",
// that opens them in place, with Copy for their Markdown at their foot (bb's Copy on the message
// copies only the summary). A batch of news leads with its first row's summary: under it, a line of
// facts, "3 updates · 14:10 to 15:38", then a row per note, its summary on one line and its time,
// each opening in place to the summary whole, its picture and its details. Every word but the
// plugin's facts and labels is the manager's, drawn as work-markdown.tsx draws it.
import "./notes.css";
import { experimental_copyToClipboard, experimental_Icon as Icon, experimental_useRpcQuery, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import { coordinatorContract as contract, type ChatNotes } from "../../contract.ts";
import { span } from "../../model/chat/news/batch.ts";
import { idsOfDirective, NOTES_DIRECTIVE, readingMinutes, visibleText } from "../../model/chat/note.ts";
import { Unfold } from "../ui/motion/unfold.tsx";
import { ReadFailure } from "../ui/read-failure.tsx";
import { shortTime } from "../ui/time.ts";
import { useFold, WorkMarkdown } from "./work-markdown.tsx";

export const notesDirective = { id: NOTES_DIRECTIVE, component: MessageNotes };

type Work = ChatNotes["work"];
type ShownNote = Extract<ChatNotes["message"], { kind: "note" }>["note"];
type BatchRows = Extract<ChatNotes["message"], { kind: "batch" }>["rows"];
type Row = BatchRows[number];
/** The chat message the directive is in, as bb hands it. */
type InMessage = PluginMessageDirectiveProps["message"];

function MessageNotes({ attributes, message }: PluginMessageDirectiveProps) {
  const read = experimental_useRpcQuery({ contract, method: "chatNotes", input: { ids: idsOfDirective(attributes.ids) } });
  if (read.error !== null) return <ReadFailure onRetry={() => void read.refetch()}>Could not read this message's details: {read.error.message}</ReadFailure>;
  if (read.data === undefined) return <PendingRow />;
  // why nothing: the manager is gone, and its notes with it.
  if (read.data === null) return null;
  const { work, message: shown } = read.data;
  return (
    <div className="rmi-notes">
      {shown.kind === "note" ? <OneNote note={shown.note} at={shown.at} work={work} message={message} /> : <Batch rows={shown.rows} work={work} message={message} />}
    </div>
  );
}

/** A note under its summary: its time when it is news, its picture shown open, then its details, folded. */
function OneNote({ note, at, work, message }: { note: ShownNote; at: number | null; work: Work; message: InMessage }) {
  return (
    <>
      {at !== null && <p className="rmi-notes-facts">{shortTime(at)}</p>}
      {note.visual !== null && <WorkMarkdown content={note.visual} work={work} message={message} />}
      {note.details !== null && <Details details={note.details} work={work} message={message} />}
    </>
  );
}

/** The details' row, "Details · 2 min read", and the details it opens in place, under the row where the reader pressed it. */
function Details({ details, work, message }: { details: string; work: Work; message: InMessage }) {
  const fold = useFold();
  return (
    <div className="rmi-notes-details">
      <button ref={fold.row} type="button" className="rmi-notes-row" aria-expanded={fold.open} aria-controls={fold.body} onClick={fold.toggle}>
        <span className="rmi-notes-label">Details</span>
        <span className="rmi-notes-meta">· {readingMinutes(details)} min read</span>
        <Icon name="ChevronDown" className="rmi-notes-chevron" aria-hidden />
      </button>
      <Unfold open={fold.open} id={fold.body} onShutAroundFocus={fold.focusRow}>
        <div className="rmi-notes-open">
          <WorkMarkdown content={details} work={work} message={message} />
          <CopyDetails details={details} />
        </div>
      </Unfold>
    </div>
  );
}

/** A batch of news: its facts, then a row per note, in the order the plugin gives them. */
function Batch({ rows, work, message }: { rows: BatchRows; work: Work; message: InMessage }) {
  return (
    <>
      <p className="rmi-notes-facts">{factsOf(rows)}</p>
      <ul className="rmi-news-rows">
        {rows.map((row) => (
          <li key={row.id}>
            <NewsRow row={row} work={work} message={message} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** One note of a batch: its summary on one line and its time; opened, the summary whole, its picture and its details. */
function NewsRow({ row, work, message }: { row: Row; work: Work; message: InMessage }) {
  const fold = useFold();
  return (
    <div className="rmi-notes-details">
      <button ref={fold.row} type="button" className="rmi-notes-row rmi-news-row" aria-expanded={fold.open} aria-controls={fold.body} onClick={fold.toggle}>
        <span className="rmi-news-line">{visibleText(row.summary)}</span>
        <span className="rmi-notes-meta">{shortTime(row.at)}</span>
        <Icon name="ChevronDown" className="rmi-notes-chevron" aria-hidden />
      </button>
      <Unfold open={fold.open} id={fold.body} onShutAroundFocus={fold.focusRow}>
        <div className="rmi-notes-open">
          <WorkMarkdown content={row.summary} work={work} message={message} />
          {row.visual !== null && <WorkMarkdown content={row.visual} work={work} message={message} />}
          {row.details !== null && <WorkMarkdown content={row.details} work={work} message={message} />}
          {row.details !== null && <CopyDetails details={row.details} />}
        </div>
      </Unfold>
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

/** A batch's facts, "3 updates · 14:10 to 15:38": how many, and when the oldest and newest were written. */
function factsOf(rows: BatchRows): string {
  const { count, from, to } = span(rows);
  return `${count} updates · ${shortTime(from)} to ${shortTime(to)}`;
}

/** How long Copy shows whether it copied. */
const SHOWN_FOR_MS = 1_500;

type Copied = "copied" | "failed";
/** Copy as it reads: ready, just copied, or just failed (bb's clipboard took nothing). */
const COPY_LOOKS: Record<Copied | "idle", { label: string; title: string; icon: string }> = {
  idle: { label: "Copy the details", title: "Copy", icon: "Copy" },
  copied: { label: "Copied the details", title: "Copied", icon: "Check" },
  failed: { label: "Couldn't copy the details", title: "Couldn't copy", icon: "X" },
};
