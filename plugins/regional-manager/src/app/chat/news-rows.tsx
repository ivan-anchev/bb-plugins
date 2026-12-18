// A batch of news under the manager's line: a quiet line of facts, "3 updates · 14:10 to 15:38",
// then one card with a row per subject, in the order the plugin gives them. A row is the subject's
// chip, its latest summary on one line, its time and "· 1 earlier"; opened, the summary whole, its
// picture and details, then Earlier: each update it replaced, dated, with its own Details row. Each
// update the work thread can show the turn of has Show in work thread: at the foot of the opened
// row's latest update, beside Copy, and beside each earlier update's time.
import "../board/issue/row/row-box.css";
import { experimental_Icon as Icon, useBbNavigate, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import type { ChatNotes } from "../../contract.ts";
import { span } from "../../model/chat/news/batch.ts";
import { visibleText } from "../../model/chat/note.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { Unfold } from "../ui/motion/unfold.tsx";
import { shortTime } from "../ui/time.ts";
import { CopyDetails, Details } from "./details.tsx";
import { SubjectChip } from "./subject-chip.tsx";
import { useFold, WorkMarkdown } from "./work-markdown.tsx";
import { SHOW_IN_WORK } from "../thread/show-in-work.ts";
import { openWork } from "../thread/work-thread.ts";

type Work = ChatNotes["work"];
type BatchRows = Extract<ChatNotes["message"], { kind: "batch" }>["rows"];
type Row = BatchRows[number];
type Update = Row["latest"];
/** The chat message the directive is in, as bb hands it. */
type InMessage = PluginMessageDirectiveProps["message"];
/** Where a batch's words are drawn from: its manager's board, its work thread, and the message it is in. */
type Context = { coordinatorId: CoordinatorId; work: Work; message: InMessage };

export function NewsBatch({ rows, ...context }: { rows: BatchRows } & Context) {
  return (
    <>
      <p className="rmi-notes-facts">{factsOf(rows)}</p>
      <ul className="rmi-news-rows">
        {rows.map((row) => (
          <li key={row.latest.id}>
            <NewsRow row={row} {...context} />
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * One subject's row, Activity Sidebar's row (board/issue/row/row-box.css): its button is the summary,
 * and presses for the whole row; the subject's chip sits beside it, its issue link its own press.
 * Opened, its latest update whole, then Earlier.
 */
function NewsRow({ row: { about, latest, earlier }, ...context }: { row: Row } & Context) {
  const fold = useFold();
  const { work, message } = context;
  return (
    <div className="rmi-notes-details">
      <div className="rmi-rowbox rmi-news-rowbox">
        <Icon name="ChevronDown" className="rmi-news-chevron" aria-hidden />
        {about !== null && <SubjectChip coordinatorId={context.coordinatorId} about={about} />}
        {/* why a label: opened, the summary's words are hidden, and the button would have no name left. */}
        <button ref={fold.row} type="button" className="rmi-row" aria-label={visibleText(latest.summary)} aria-expanded={fold.open} aria-controls={fold.body} onClick={fold.toggle}>
          <span className="rmi-news-line">{visibleText(latest.summary)}</span>
        </button>
        <span className="rmi-notes-meta rmi-news-when">
          {shortTime(latest.at)}
          {earlier.length > 0 && ` · ${earlier.length} earlier`}
        </span>
      </div>
      <Unfold open={fold.open} id={fold.body} onShutAroundFocus={fold.focusRow}>
        <div className="rmi-notes-open">
          <WorkMarkdown content={latest.summary} work={work} message={message} />
          {latest.visual !== null && <WorkMarkdown content={latest.visual} work={work} message={message} />}
          {latest.details !== null && <WorkMarkdown content={latest.details} work={work} message={message} />}
          {/* why above Earlier: the foot's buttons act on the latest update, and under Earlier they would read as the last earlier one's. */}
          {(latest.opensAt !== undefined || latest.details !== null) && (
            <div className="rmi-notes-foot">
              {latest.opensAt !== undefined && <ShowInWork workThreadId={work.threadId} opensAt={latest.opensAt} />}
              {latest.details !== null && <CopyDetails details={latest.details} />}
            </div>
          )}
          {earlier.length > 0 && <Earlier updates={earlier} work={work} message={message} />}
        </div>
      </Unfold>
    </div>
  );
}

/** The updates a row's latest replaced, newest first: each its time, its summary, and its own Details row. */
function Earlier({ updates, work, message }: { updates: readonly Update[]; work: Work; message: InMessage }) {
  return (
    <section className="rmi-earlier" aria-label="Earlier">
      <h4 className="rmi-earlier-title">Earlier</h4>
      {updates.map((update) => (
        <div key={update.id} className="rmi-earlier-update">
          <span className="rmi-earlier-time">{shortTime(update.at)}</span>
          {update.opensAt !== undefined && (
            <span className="rmi-earlier-action">
              <ShowInWork workThreadId={work.threadId} opensAt={update.opensAt} />
            </span>
          )}
          <div className="rmi-earlier-body">
            <WorkMarkdown content={update.summary} work={work} message={message} />
            {(update.visual !== null || update.details !== null) && <Details visual={update.visual} details={update.details} work={work} message={message} />}
          </div>
        </div>
      ))}
    </section>
  );
}

/** Show in work thread for one update: the work thread in a split on the right, at the turn that wrote it. */
function ShowInWork({ workThreadId, opensAt }: { workThreadId: string; opensAt: number }) {
  const navigate = useBbNavigate();
  return (
    <button type="button" className="rmi-notes-icon" aria-label={SHOW_IN_WORK} title={SHOW_IN_WORK} onClick={() => openWork(navigate, { workThreadId, messageSeq: opensAt })}>
      <Icon name="PanelRight" aria-hidden />
    </button>
  );
}

// ------------------------------------------------------------------ layer 2

/** A batch's facts, "3 updates · 14:10 to 15:38": how many updates, earlier ones included, and when the oldest and newest were written. */
function factsOf([first, ...rest]: BatchRows): string {
  const { count, from, to } = span([first.latest, ...first.earlier, ...rest.flatMap(({ latest, earlier }) => [latest, ...earlier])]);
  return `${count} updates · ${shortTime(from)} to ${shortTime(to)}`;
}
