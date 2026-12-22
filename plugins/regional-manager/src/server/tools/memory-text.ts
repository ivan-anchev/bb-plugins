import type { PluginAgentToolResult } from "@get-bb/plugin-sdk";
import type { Held, HeldFile } from "../../model/compaction/caught-up.ts";
import type { MemoryFile, MemoryText, WriteOutcome } from "../../model/memory-file.ts";
import { CORE_FILES, GOAL_FILE, RULES_FILE, type Memory } from "../memory/memory-files.ts";
import { isReportFile } from "../memory/report-file.ts";

const CATCH_UP_BUDGET_CHARS = 40_000;
const READ_BUDGET_CHARS = 60_000;

const ALWAYS_WHOLE: readonly MemoryFile[] = [GOAL_FILE, RULES_FILE];

export function catchUpText(memory: Pick<Memory, "read" | "list">, edited: readonly MemoryFile[], held: Held | null): { text: string; shown: ReadonlySet<MemoryFile>; whole: HeldFile[] } {
  const { sections, given, unchanged } = wholeSections(memory, [...new Set([...ALWAYS_WHOLE, ...edited])], unedited(held, edited));
  const shown = new Set(given.map(({ file }) => file));
  const elsewhere = elsewhereText(memory, edited, new Set([...shown, ...unchanged.map(({ file }) => file)]));
  const text = [...sections, unchanged.length === 0 ? null : unchangedText(unchanged), elsewhere].filter((section) => section !== null).join("\n\n");
  return { text, shown, whole: [...given, ...unchanged].filter(({ file }) => ALWAYS_WHOLE.includes(file)) };
}

const unedited = (held: Held | null, edited: readonly MemoryFile[]): Held =>
  new Map([...(held ?? [])].filter(([file]) => ALWAYS_WHOLE.includes(file) && !edited.includes(file)));

function wholeSections(memory: Pick<Memory, "read">, files: readonly MemoryFile[], held: Held): { sections: string[]; given: HeldFile[]; unchanged: HeldFile[] } {
  const sections: string[] = [];
  const given: HeldFile[] = [];
  const unchanged: HeldFile[] = [];
  let used = 0;
  for (const file of files) {
    const text = memory.read(file).text;
    if (text === null) continue;
    if (held.get(file) === text.version) {
      unchanged.push({ file, version: text.version });
      continue;
    }
    const section = sectionOf(file, text);
    if (used + section.length > CATCH_UP_BUDGET_CHARS) continue;
    sections.push(section);
    given.push({ file, version: text.version });
    used += section.length;
  }
  return { sections, given, unchanged };
}

function elsewhereText(memory: Pick<Memory, "read" | "list">, edited: readonly MemoryFile[], named: ReadonlySet<MemoryFile>): string | null {
  const files = memory.list().filter((file) => !named.has(file));
  const others = files.filter((file) => !CORE_FILES.includes(file));
  const listed = files.filter((file) => CORE_FILES.includes(file) || edited.includes(file)).map((file) => `${file} (${sizeOf(memory, file)} characters)`);
  const rest = others.filter((file) => !isReportFile(file) && !edited.includes(file));
  const reports = others.filter(isReportFile).length;
  const parts = [
    listed.length === 0 ? null : notShownText(listed),
    rest.length === 0 ? null : `Other files: ${rest.join(", ")}.`,
    reports === 0 ? null : `reports/ holds ${reports} research ${reports === 1 ? "report" : "reports"}: issue_search and issue_read name each issue's.`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : ["## Your other memory files", ...parts].join("\n\n");
}

const unchangedText = (unchanged: readonly HeldFile[]): string =>
  `## Unchanged: ${unchanged.map(({ file, version }) => `${file} (version ${version})`).join(", ")}\n\nAn earlier catch-up gave ${unchanged.length === 1 ? "it" : "them"} whole since your context last started or was compacted, so ${unchanged.length === 1 ? "it isn't" : "they aren't"} repeated: follow ${unchanged.length === 1 ? "it" : "them"} as given there. If you no longer hold ${unchanged.length === 1 ? "its" : "one's"} text, read it with crew_memory_read.`;

const sizeOf = (memory: Pick<Memory, "read">, file: MemoryFile): string => (memory.read(file).text?.content.length ?? 0).toLocaleString("en");

const notShownText = (named: readonly string[]): string =>
  `Not shown: ${named.join(", ")}. Read one with crew_memory_read before you rely on it or write it, unless this conversation already holds its latest text: what you last wrote or read of it.`;

export function readText(file: MemoryFile, text: MemoryText): string {
  if (text.content.length <= READ_BUDGET_CHARS) return sectionOf(file, text);
  const shown = { ...text, content: text.content.slice(0, READ_BUDGET_CHARS) };
  return `${sectionOf(file, shown)}\n\n[${file} is cut here: it has ${text.content.length} characters, and one read returns ${READ_BUDGET_CHARS}. Don't write it back whole from this read.]`;
}

export function writeResult(file: MemoryFile, outcome: WriteOutcome): PluginAgentToolResult {
  switch (outcome.outcome) {
    case "saved":
      return `Saved ${file}, now version ${outcome.version}.`;
    case "conflict":
      return { content: [{ type: "text", text: conflictText(file, outcome.current.text) }], isError: true };
  }
}

const conflictText = (file: MemoryFile, current: MemoryText | null): string =>
  current === null
    ? `Nothing was written: ${file} no longer exists. Write it again with baseVersion null to create it.`
    : `Nothing was written: ${file} changed since you read it, maybe edited by the user. Merge your change into its current text below, keeping their edits, and write again with baseVersion "${current.version}".\n\n${sectionOf(file, current)}`;

const sectionOf = (file: MemoryFile, text: MemoryText | null): string =>
  text === null ? `## ${file} (no such file)` : `## ${file} (version ${text.version})\n\n${text.content.trim()}`;
