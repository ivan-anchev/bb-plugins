import { useId, useLayoutEffect, useState, type FocusEvent } from "react";
import { Unfold } from "../../../../ui/motion/unfold.tsx";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { DiscloseGlyph } from "../../detail/disclose-glyph.tsx";

const PEEK = 160;

export function QuestionContext({ text }: { text: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const folds = useTallerThan(content, PEEK);
  return (
    <div className="rmi-q-context">
      <Unfold open={open} id={id} peek={{ px: PEEK, cut: folds }}>
        <div ref={setContent} onFocus={(event) => hidesFocus(event) && setOpen(true)}>
          <TabMarkdown text={text} />
        </div>
      </Unfold>
      {folds && (
        <button type="button" className="rmi-q-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <DiscloseGlyph />
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

function hidesFocus({ target, currentTarget }: FocusEvent<HTMLElement>): boolean {
  const fold = currentTarget.closest(".rmi-unfold");
  if (fold === null || !currentTarget.contains(target)) return false;
  return target.getBoundingClientRect().bottom - currentTarget.getBoundingClientRect().top > fold.getBoundingClientRect().height;
}

function useTallerThan(content: HTMLElement | null, px: number): boolean {
  const [taller, setTaller] = useState(false);
  useLayoutEffect(() => {
    if (content === null) return;
    const measure = () => setTaller(content.scrollHeight > px);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [content, px]);
  return taller;
}
