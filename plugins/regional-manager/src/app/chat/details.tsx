// A note's folded part: one quiet row, "Details · 2 min read", that opens its picture and details in
// place, with Copy for their Markdown at their foot (bb's Copy on the message copies only the summary).
import { experimental_copyToClipboard, experimental_Icon as Icon, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { ChatNotes } from "../../contract.ts";
import { readingMinutes } from "../../model/chat/note.ts";
import { Unfold } from "../ui/motion/unfold.tsx";
import { useFold, WorkMarkdown } from "./work-markdown.tsx";

type Work = ChatNotes["work"];
/** The chat message the directive is in, as bb hands it. */
type InMessage = PluginMessageDirectiveProps["message"];

/**
 * The Details row, with the details' reading time when there are details, and what it opens in place,
 * under the row where the reader pressed it: the picture (null: none shown here), then the details.
 */
export function Details({ visual = null, details, work, message }: { visual?: string | null; details: string | null; work: Work; message: InMessage }) {
  const fold = useFold();
  return (
    <div className="rmi-notes-details">
      <button ref={fold.row} type="button" className="rmi-notes-row" aria-expanded={fold.open} aria-controls={fold.body} onClick={fold.toggle}>
        <span className="rmi-notes-label">Details</span>
        {details !== null && <span className="rmi-notes-meta">· {readingMinutes(details)} min read</span>}
        <Icon name="ChevronDown" className="rmi-notes-chevron" aria-hidden />
      </button>
      <Unfold open={fold.open} id={fold.body} onShutAroundFocus={fold.focusRow}>
        <div className="rmi-notes-open">
          {visual !== null && <WorkMarkdown content={visual} work={work} message={message} />}
          {details !== null && <WorkMarkdown content={details} work={work} message={message} />}
          {details !== null && (
            <div className="rmi-notes-foot">
              <CopyDetails details={details} />
            </div>
          )}
        </div>
      </Unfold>
    </div>
  );
}

/** Copy, for the details' foot: their Markdown as the manager wrote it, its images pointed at their copies; for a moment after, whether it copied. */
export function CopyDetails({ details }: { details: string }) {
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
    <button type="button" className="rmi-notes-icon" aria-label={label} title={title} onClick={() => void copy()}>
      <Icon name={icon} aria-hidden />
    </button>
  );
}

// ------------------------------------------------------------------ layer 2

/** How long Copy shows whether it copied. */
const SHOWN_FOR_MS = 1_500;

type Copied = "copied" | "failed";
/** Copy as it reads: ready, just copied, or just failed (bb's clipboard took nothing). */
const COPY_LOOKS: Record<Copied | "idle", { label: string; title: string; icon: string }> = {
  idle: { label: "Copy the details", title: "Copy", icon: "Copy" },
  copied: { label: "Copied the details", title: "Copied", icon: "Check" },
  failed: { label: "Couldn't copy the details", title: "Couldn't copy", icon: "X" },
};
