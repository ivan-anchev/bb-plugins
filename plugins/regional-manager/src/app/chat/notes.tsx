// A manager's note in its chat: bb hands the plugin each `::rm-notes{ids="…"}` line of a manager's
// message (model/chat/note.ts messageMarkdown, newsMarkdown), and this draws it under the message's
// first paragraph. One note's first paragraph is its summary: under it, when it is news, what it is
// about (a pointer's issue) and its time, then its picture shown open, then its details folded under
// one quiet row (details.tsx). Messages the plugin posted from 0.61 to 0.65 can hold more, and still
// draw as they did, read-only: a batch of news, several posted together or joined since, leads with
// its first row's summary as posted, then its facts and a row per subject (news-rows.tsx), a
// question's line leading its issue's; an answer that carried news shows its picture and Details
// row, then the news' facts and rows, one update too. Every word but the plugin's facts and labels is
// the manager's, drawn as work-markdown.tsx draws it.
import "./notes.css";
import { experimental_useRpcQuery, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { coordinatorContract as contract, type ChatNotes } from "../../contract.ts";
import { idsOfDirective, NOTES_DIRECTIVE, ONLY, SUMMARY_ONLY } from "../../model/chat/note.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { ReadFailure } from "../ui/read-failure.tsx";
import { shortTime } from "../ui/time.ts";
import { Details } from "./details.tsx";
import { NewsBatch } from "./news-rows.tsx";
import { SubjectChip } from "./subject-chip.tsx";
import { WorkMarkdown } from "./work-markdown.tsx";

export const notesDirective = { id: NOTES_DIRECTIVE, component: MessageNotes };

type Work = ChatNotes["work"];
type OneMessage = Pick<Extract<ChatNotes["message"], { kind: "note" }>, "note" | "news">;
/** The chat message the directive is in, as bb hands it. */
type InMessage = PluginMessageDirectiveProps["message"];

function MessageNotes({ attributes, message }: PluginMessageDirectiveProps) {
  // why nothing, unread: the line only names a note that has nothing beyond its summary (note.ts messageMarkdown).
  return attributes[ONLY] === SUMMARY_ONLY ? null : <ReadNotes ids={attributes.ids} message={message} />;
}

function ReadNotes({ ids, message }: { ids: string | undefined; message: InMessage }) {
  const read = experimental_useRpcQuery({ contract, method: "chatNotes", input: { ids: idsOfDirective(ids) } });
  if (read.error !== null) return <ReadFailure onRetry={() => void read.refetch()}>Could not read this message's details: {read.error.message}</ReadFailure>;
  if (read.data === undefined) return <PendingRow />;
  // why nothing: the manager is gone, and its notes with it.
  if (read.data === null) return null;
  const { coordinatorId, work, message: shown } = read.data;
  return <div className="rmi-notes">{bodyOf(shown, { coordinatorId, work, message })}</div>;
}

/** What the directive draws of a message's notes: one note, a batch of news, or an answer's note over the news it carries. */
function bodyOf(shown: ChatNotes["message"], context: { coordinatorId: CoordinatorId; work: Work; message: InMessage }) {
  switch (shown.kind) {
    case "note":
      return <OneNote note={shown.note} news={shown.news} {...context} />;
    case "batch":
      return <NewsBatch rows={shown.rows} {...context} />;
    case "answer":
      return (
        <>
          <OneNote note={shown.note} news={null} {...context} />
          <NewsBatch rows={shown.rows} {...context} />
        </>
      );
    default:
      return shown satisfies never;
  }
}

/** A note under its summary: when it is news, what it is about and when it was written; its picture shown open; then its details, folded. */
function OneNote({ note, news, coordinatorId, work, message }: OneMessage & { coordinatorId: CoordinatorId; work: Work; message: InMessage }) {
  return (
    <>
      {news !== null && (
        <p className="rmi-notes-facts">
          {news.about !== null && (
            <>
              <SubjectChip coordinatorId={coordinatorId} about={news.about} />
              <span aria-hidden>·</span>
            </>
          )}
          <span>{shortTime(news.at)}</span>
        </p>
      )}
      {note.visual !== null && <WorkMarkdown content={note.visual} work={work} message={message} />}
      {note.details !== null && <Details details={note.details} work={work} message={message} />}
    </>
  );
}

/** The row while the note is read: its label alone, so the message doesn't jump as the read lands. */
function PendingRow() {
  return (
    <div className="rmi-notes" aria-busy="true">
      <span className="rmi-notes-row" data-pending="">
        Details
      </span>
    </div>
  );
}
