import { experimental_copyToClipboard, experimental_Icon as Icon, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { ChatNotes } from "../../contract.ts";
import { Unfold } from "../ui/motion/unfold.tsx";
import { useFold, WorkMarkdown } from "./work-markdown.tsx";

type Work = ChatNotes["work"];
type InMessage = PluginMessageDirectiveProps["message"];

export function Details({ visual = null, details, work, message }: { visual?: string | null; details: string | null; work: Work; message: InMessage }) {
  const fold = useFold();
  return (
    <div className="rmi-notes-details">
      <button ref={fold.row} type="button" className="rmi-notes-row" aria-expanded={fold.open} aria-controls={fold.body} onClick={fold.toggle}>
        Details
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

const SHOWN_FOR_MS = 1_500;

type Copied = "copied" | "failed";
const COPY_LOOKS: Record<Copied | "idle", { label: string; title: string; icon: string }> = {
  idle: { label: "Copy the details", title: "Copy", icon: "Copy" },
  copied: { label: "Copied the details", title: "Copied", icon: "Check" },
  failed: { label: "Couldn't copy the details", title: "Couldn't copy", icon: "X" },
};
