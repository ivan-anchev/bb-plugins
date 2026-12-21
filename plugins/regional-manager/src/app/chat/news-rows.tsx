// A batch of news under its message's first paragraph, as the plugin posted it from 0.61 to 0.65,
// when news joined a message the user hadn't read or rode under an answer: it makes none now, and
// these messages stay in users' chats, drawn read-only. A quiet line of facts, "3 updates · 14:10 to
// 15:38", then one card with a row per subject, in the order the plugin gives them, a question's line
// leading its issue's row (server/chat/reply/history-rows.ts). A row is the subject's chip, its latest summary
// on one line, its time and "· 1 earlier"; opened, the summary whole, its picture and details, then
// Earlier: each update it replaced, dated, with its own Details row. Each update the work thread can
// show the turn of has Show in work thread: at the foot of the opened row's latest update, beside
// Copy, and beside each earlier update's time.
import "../board/issue/row/row-box.css";
import { experimental_Icon as Icon, useBbNavigate, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import type { ChatNotes } from "../../contract.ts";
import { visibleText } from "../../model/chat/note.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { Unfold } from "../ui/motion/unfold.tsx";
import { shortTime } from "../ui/time.ts";
import { CopyDetails, Details } from "./details.tsx";
import { SubjectChip } from "./subject-chip.tsx";
import { useFold, WorkMarkdown } from "./work-markdown.tsx";
import { SHOW_IN_WORK } from "../thread/show-in-work.ts";
import { openWork, useWorkThreadOf, type WorkTarget } from "../thread/work-thread.ts";

type Work = ChatNotes["work"];
type BatchRows = Extract<ChatNotes["message"], { kind: "batch" | "answer" }>["rows"];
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
  const targetOf = useTargetOf(message.threadId);
  const latestTarget = targetOf(latest);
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
        <div className="rmi-news-open">
          <WorkMarkdown content={latest.summary} work={work} message={message} />
          {latest.visual !== null && <WorkMarkdown content={latest.visual} work={work} message={message} />}
          {latest.details !== null && <WorkMarkdown content={latest.details} work={work} message={message} />}
          {/* why above Earlier: the foot's buttons act on the latest update, and under Earlier they would read as the last earlier one's. */}
          {(latestTarget !== null || latest.details !== null) && (
            <div className="rmi-notes-foot">
              {latestTarget !== null && <ShowInWork target={latestTarget} />}
              {latest.details !== null && <CopyDetails details={latest.details} />}
            </div>
          )}
          {earlier.length > 0 && <Earlier updates={earlier} work={work} message={message} targetOf={targetOf} />}
        </div>
      </Unfold>
    </div>
  );
}

/** The updates a row's latest replaced, newest first: each its time, its summary, and its own Details row. */
function Earlier({ updates, work, message, targetOf }: { updates: readonly Update[]; work: Work; message: InMessage; targetOf: TargetOf }) {
  return (
    <section className="rmi-earlier" aria-label="Earlier">
      <h4 className="rmi-earlier-title">Earlier</h4>
      {updates.map((update) => (
        <EarlierUpdate key={update.id} update={update} target={targetOf(update)} work={work} message={message} />
      ))}
    </section>
  );
}

/** One replaced update: its time, its own Show in work thread when it has one, its summary, and its own Details row. */
function EarlierUpdate({ update, target, work, message }: { update: Update; target: WorkTarget | null; work: Work; message: InMessage }) {
  return (
    <div className="rmi-earlier-update">
      <span className="rmi-earlier-time">{shortTime(update.at)}</span>
      {target !== null && (
        <span className="rmi-earlier-action">
          <ShowInWork target={target} />
        </span>
      )}
      <div className="rmi-earlier-body">
        <WorkMarkdown content={update.summary} work={work} message={message} />
        {(update.visual !== null || update.details !== null) && <Details visual={update.visual} details={update.details} work={work} message={message} />}
      </div>
    </div>
  );
}

/** Show in work thread for one update: the work thread in a split on the right, at the turn that wrote it. */
function ShowInWork({ target }: { target: WorkTarget }) {
  const navigate = useBbNavigate();
  return (
    <button type="button" className="rmi-notes-icon" aria-label={SHOW_IN_WORK} title={SHOW_IN_WORK} onClick={() => openWork(navigate, target)}>
      <Icon name="PanelRight" aria-hidden />
    </button>
  );
}

// ------------------------------------------------------------------ layer 2

/** Where an update's Show in work thread opens; null: it has no turn, or offers none. */
type TargetOf = (update: Update) => WorkTarget | null;

/**
 * Where each update's Show in work thread opens, in the chat `chatThreadId`: its work thread at the
 * update's turn; none for an update with no turn, nor in a thread that is no longer the manager's
 * chat (switched off, archived), as the message's own action offers none there (show-in-work.ts).
 */
function useTargetOf(chatThreadId: string): TargetOf {
  const workThreadId = useWorkThreadOf(chatThreadId);
  return (update) => (workThreadId === null || update.opensAt === undefined ? null : { workThreadId, messageSeq: update.opensAt });
}

/**
 * A batch's facts, "3 updates · 14:10 to 15:38": how many updates, earlier ones included, and when
 * the oldest and newest were written; "1 update · 14:10" for the one an answer carries.
 */
function factsOf(rows: BatchRows): string {
  const times = rows.flatMap(({ latest, earlier }) => [latest, ...earlier].map(({ at }) => at));
  const [count, from, to] = [times.length, Math.min(...times), Math.max(...times)];
  return count === 1 ? `1 update · ${shortTime(from)}` : `${count} updates · ${shortTime(from)} to ${shortTime(to)}`;
}
