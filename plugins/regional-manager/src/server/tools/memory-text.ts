// What the memory tools say to an agent. Every file shown whole comes with the version a write must
// name to replace it; a file not shown is named without one, so no write can replace text the
// manager hasn't read: a version only travels with its text.
import type { PluginAgentToolResult } from "@get-bb/plugin-sdk";
import type { MemoryFile, MemoryText, WriteOutcome } from "../../model/memory-file.ts";
import { CORE_FILES, GOAL_FILE, RULES_FILE, type Memory } from "../memory/memory-files.ts";
import { isReportFile } from "../memory/report-file.ts";

/** The most a catch-up shows whole; a file past it is named, for reading on its own. */
const CATCH_UP_BUDGET_CHARS = 40_000;
/** The most one file read returns. */
const READ_BUDGET_CHARS = 60_000;

/**
 * The files every catch-up shows whole. why these two: the goal and the user's standing rules
 * govern every turn, and a rule the manager can't see is one it breaks without knowing. NOTES.md
 * and CREW.md are the manager's own writing, read when it plans or briefs.
 */
const ALWAYS_WHOLE: readonly MemoryFile[] = [GOAL_FILE, RULES_FILE];

/**
 * The memory section of a catch-up (`text`) and the files it shows whole (`shown`): GOAL.md and
 * RULES.md, then each file the user edited since the last catch-up (`edited`, from this catch-up's
 * updates), each once and with its version, as much as the budget allows; then the other core
 * files by name and size, other files by name, and reports counted.
 *
 * why the user's edits whole: they are the only change to a file the manager didn't make itself,
 * and each update is returned once, so this is the one time the manager is shown it.
 */
export function catchUpText(memory: Pick<Memory, "read" | "list">, edited: readonly MemoryFile[]): { text: string; shown: ReadonlySet<MemoryFile> } {
  const whole = [...new Set([...ALWAYS_WHOLE, ...edited])];
  const sections: string[] = [];
  const shown = new Set<MemoryFile>();
  let used = 0;
  for (const file of whole) {
    const text = memory.read(file).text;
    const section = sectionOf(file, text);
    if (text === null || used + section.length > CATCH_UP_BUDGET_CHARS) continue;
    sections.push(section);
    shown.add(file);
    used += section.length;
  }
  const files = memory.list().filter((file) => !shown.has(file));
  const others = files.filter((file) => !CORE_FILES.includes(file));
  const named = files.filter((file) => CORE_FILES.includes(file) || edited.includes(file)).map((file) => `${file} (${sizeOf(memory, file)} characters)`);
  const rest = others.filter((file) => !isReportFile(file) && !edited.includes(file));
  const reports = others.filter(isReportFile).length;
  const elsewhere = [
    named.length === 0 ? null : notShownText(named),
    rest.length === 0 ? null : `Other files: ${rest.join(", ")}.`,
    reports === 0 ? null : `reports/ holds ${reports} research ${reports === 1 ? "report" : "reports"}: issue_search and issue_read name each issue's.`,
  ].filter((part) => part !== null);
  if (elsewhere.length > 0) sections.push(["## Your other memory files", ...elsewhere].join("\n\n"));
  return { text: sections.join("\n\n"), shown };
}

const sizeOf = (memory: Pick<Memory, "read">, file: MemoryFile): string => (memory.read(file).text?.content.length ?? 0).toLocaleString("en");

/**
 * why "the latest text" and not a version: a file not shown changes only by the manager's own
 * writes, or the user's, which a catch-up shows whole once. So this conversation holds its latest
 * text unless it never did or lost it; the manager reads it then.
 */
const notShownText = (named: readonly string[]): string =>
  `Not shown: ${named.join(", ")}. Read one with crew_memory_read before you rely on it or write it, unless this conversation already holds its latest text: what you last wrote or read of it.`;

/** One file whole, or as much as the budget allows. */
export function readText(file: MemoryFile, text: MemoryText): string {
  if (text.content.length <= READ_BUDGET_CHARS) return sectionOf(file, text);
  const shown = { ...text, content: text.content.slice(0, READ_BUDGET_CHARS) };
  return `${sectionOf(file, shown)}\n\n[${file} is cut here: it has ${text.content.length} characters, and one read returns ${READ_BUDGET_CHARS}. Don't write it back whole from this read.]`;
}

/** A write's outcome; a refused write carries the file as it is now, to merge into. */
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
