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
type InMessage = PluginMessageDirectiveProps["message"];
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

function ShowInWork({ target }: { target: WorkTarget }) {
  const navigate = useBbNavigate();
  return (
    <button type="button" className="rmi-notes-icon" aria-label={SHOW_IN_WORK} title={SHOW_IN_WORK} onClick={() => openWork(navigate, target)}>
      <Icon name="PanelRight" aria-hidden />
    </button>
  );
}

type TargetOf = (update: Update) => WorkTarget | null;

function useTargetOf(chatThreadId: string): TargetOf {
  const workThreadId = useWorkThreadOf(chatThreadId);
  return (update) => (workThreadId === null || update.opensAt === undefined ? null : { workThreadId, messageSeq: update.opensAt });
}

function factsOf(rows: BatchRows): string {
  const times = rows.flatMap(({ latest, earlier }) => [latest, ...earlier].map(({ at }) => at));
  const [count, from, to] = [times.length, Math.min(...times), Math.max(...times)];
  return count === 1 ? `1 update · ${shortTime(from)}` : `${count} updates · ${shortTime(from)} to ${shortTime(to)}`;
}
