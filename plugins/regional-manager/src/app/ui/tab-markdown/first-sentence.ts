import { firstSentenceEnd } from "../../../model/one-line.ts";

export function firstSentence(drawn: HTMLElement): Range | null {
  const texts = textsIn(drawn);
  const first = texts.find((text) => /\S/.test(text.data));
  if (first === undefined) return null;
  const block = blockOf(first, drawn);
  const words = texts.slice(texts.indexOf(first)).filter((text) => block.contains(text));
  const range = document.createRange();
  range.setStart(first, 0);
  endAt(range, words, firstSentenceEnd(words.map((text) => text.data).join("")));
  return range;
}

const textsIn = (node: Node): Text[] => (node instanceof Text ? [node] : [...node.childNodes].flatMap(textsIn));

function blockOf(text: Text, drawn: HTMLElement): HTMLElement {
  for (let element = text.parentElement; element !== null && element !== drawn; element = element.parentElement) {
    if (!getComputedStyle(element).display.startsWith("inline")) return element;
  }
  return drawn;
}

function endAt(range: Range, words: Text[], at: number): void {
  let left = at;
  for (const text of words) {
    if (left <= text.length) {
      range.setEnd(text, left);
      return;
    }
    left -= text.length;
  }
}
