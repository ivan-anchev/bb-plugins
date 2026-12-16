// The context the regional manager gave with a question, as Markdown, between the question and its
// options, in the card's own ink. Longer than about eight lines, it shows its first eight, the last
// fading out, and More opens the rest the way an option's details open (unfold.tsx); Less folds it
// again. Focus reaching a link the fold hides opens it, so focus never rests where it can't be seen;
// one in the lines shown leaves it folded.
import { useId, useLayoutEffect, useState, type FocusEvent } from "react";
import { Unfold } from "../../../../ui/motion/unfold.tsx";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { DiscloseGlyph } from "../../detail/disclose-glyph.tsx";

/** Eight lines of the context's 20px. */
const PEEK = 160;

export function QuestionContext({ text }: { text: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const folds = useTallerThan(content, PEEK);
  return (
    <div className="rmi-q-context">
      {/* why one height rule, folded or not: the fold shows the first eight lines, or all of shorter text, so nothing moves as the text is measured. */}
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

/**
 * Whether what took focus in the context sits past the fold's edge, so the fold hides it. why from
 * the text's top, not the fold's: focus scrolls the folded box to show what took it, so on screen it
 * always looks inside. why the target's own DOM: React brings a portal's focus here too, as a
 * diagram's viewer opened from the context, which the fold never hides.
 */
function hidesFocus({ target, currentTarget }: FocusEvent<HTMLElement>): boolean {
  const fold = currentTarget.closest(".rmi-unfold");
  if (fold === null || !currentTarget.contains(target)) return false;
  return target.getBoundingClientRect().bottom - currentTarget.getBoundingClientRect().top > fold.getBoundingClientRect().height;
}

/**
 * Whether `content` stands taller than `px`, measured whenever it resizes, as when the tab narrows or
 * a diagram in it draws. why a layout effect: it is the browser's layout, read before paint, so a
 * long context never shows unfolded first.
 */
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
