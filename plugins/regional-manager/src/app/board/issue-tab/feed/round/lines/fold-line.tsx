import "./lines.css";
import { useId, useState, type HTMLAttributes, type ReactNode } from "react";
import { ResultGlyph } from "../result-glyph.tsx";

type FoldLineProps = {
  line: ReactNode;
  detail: ReactNode;
  card?: { element: ReactNode | null; id: string; trigger: HTMLAttributes<HTMLDivElement>; close(): void };
};

export function FoldLine({ line, detail, card }: FoldLineProps) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const press = () => {
    card?.close();
    setOpen(!open);
  };
  const described = card !== undefined && card.element !== null ? card.id : undefined;
  return (
    <li className="rmi-fold">
      <div className="rmi-fold-box" {...card?.trigger}>
        <button type="button" className="rmi-fold-row" aria-expanded={open} aria-controls={detailId} aria-describedby={described} onClick={press}>
          {line}
        </button>
        {card?.element}
      </div>
      <div id={detailId} className="rmi-fold-detail" hidden={!open}>
        {detail}
      </div>
    </li>
  );
}

type Tone = "failed" | "warning" | null;

export function NoteLine({ tone, headline, detail }: { tone: Tone; headline: string; detail: ReactNode | null }) {
  const line = (
    <>
      {tone !== null && <ResultGlyph result={tone === "failed" ? "fail" : "unverifiable"} />}
      <span className="rmi-line-title rmi-note-text" data-tone={tone ?? undefined}>
        {headline}
      </span>
    </>
  );
  if (detail !== null) return <FoldLine line={line} detail={detail} />;
  return (
    <li className="rmi-fold">
      <p className="rmi-fold-row" data-static>
        {line}
      </p>
    </li>
  );
}
