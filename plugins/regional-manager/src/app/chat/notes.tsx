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
type InMessage = PluginMessageDirectiveProps["message"];

function MessageNotes({ attributes, message }: PluginMessageDirectiveProps) {
  return attributes[ONLY] === SUMMARY_ONLY ? null : <ReadNotes ids={attributes.ids} message={message} />;
}

function ReadNotes({ ids, message }: { ids: string | undefined; message: InMessage }) {
  const read = experimental_useRpcQuery({ contract, method: "chatNotes", input: { ids: idsOfDirective(ids) } });
  if (read.error !== null) return <ReadFailure onRetry={() => void read.refetch()}>Could not read this message's details: {read.error.message}</ReadFailure>;
  if (read.data === undefined) return <PendingRow />;
  if (read.data === null) return null;
  const { coordinatorId, work, message: shown } = read.data;
  return <div className="rmi-notes">{bodyOf(shown, { coordinatorId, work, message })}</div>;
}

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

function PendingRow() {
  return (
    <div className="rmi-notes" aria-busy="true">
      <span className="rmi-notes-row" data-pending="">
        Details
      </span>
    </div>
  );
}
