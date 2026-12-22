export const ONE_LINE = /^[^\r\n\u2028\u2029]*$/;

export function clipped(text: string, max: number): string {
  const line = text.replaceAll(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

export function headline(text: string, max: number): string {
  const trimmed = text.trim();
  return clipped(trimmed.slice(0, firstSentenceEnd(trimmed)), max);
}

export function firstSentenceEnd(text: string): number {
  const end = SENTENCE_END.exec(text);
  return end === null ? text.length : end.index + end[0].length;
}

const SENTENCE_END = /[.!?][”’"')\]]*(?=\s|$)|[。！？][”’"')\]」』）]*/;
