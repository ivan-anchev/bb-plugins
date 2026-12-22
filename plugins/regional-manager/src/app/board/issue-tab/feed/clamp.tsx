import { useLayoutEffect, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";

type ClampProps = { lines: 1 | 3; whole?: (text: HTMLElement) => Range | null; className: string; children: ReactNode };

export function Clamp({ lines, whole, className, children }: ClampProps) {
  const [text, setText] = useState<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const { cut, shown } = useCut(text, lines, whole);
  const body = (
    <span ref={setText} className={`rmi-clamp ${className}`} style={linesStyle(shown)} data-open={open || undefined}>
      {children}
    </span>
  );
  if (!cut) return body;
  return (
    <button type="button" className="rmi-clamp-press" aria-expanded={open} onClick={(event) => onLink(event) || setOpen(!open)} onFocus={(event) => event.target === event.currentTarget || setOpen(true)}>
      {body}
    </button>
  );
}

function useCut(text: HTMLElement | null, lines: ClampProps["lines"], whole: ClampProps["whole"]): { cut: boolean; shown: number } {
  const [cut, setCut] = useState(false);
  const [shown, setShown] = useState<number>(lines);
  useLayoutEffect(() => {
    if (text === null) return;
    const measure = () => {
      if (text.dataset.open !== undefined) return;
      const fold = foldLines(text, lines, whole);
      text.style.setProperty("--rmi-lines", String(fold));
      setShown(fold);
      setCut(text.scrollHeight > text.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [text, lines, whole]);
  return { cut, shown };
}

function foldLines(text: HTMLElement, lines: ClampProps["lines"], whole: ClampProps["whole"]): number {
  const kept = whole === undefined ? null : whole(text);
  return kept === null ? lines : Math.max(lines, linesOf(kept) + 1);
}

function linesOf(range: Range): number {
  let lines = 0;
  let lineFoot = -Infinity;
  for (const box of [...range.getClientRects()].sort((a, b) => a.top - b.top)) {
    const below = box.top + box.height / 2 > lineFoot;
    if (below) lines += 1;
    lineFoot = below ? box.bottom : Math.max(lineFoot, box.bottom);
  }
  return lines;
}

const onLink = (event: MouseEvent): boolean => event.target instanceof Element && event.target.closest("a[href]") !== null;

const linesStyle = (lines: number): CSSProperties & Record<"--rmi-lines", number> => ({ "--rmi-lines": lines });
