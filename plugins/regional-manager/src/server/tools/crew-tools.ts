// The regional manager's tools that are about the whole crew rather than one issue or agent:
// catching up, its memory, its reminders, its questions to the user, their answers given in its
// thread or a comment, and its withdrawal of one that's moot, and ending a quiet turn. Every call resolves the
// caller's role from the plugin's database by its thread id, never from the thread's metadata, which
// any client, plugin or the thread's own agent can write.
import { z } from "zod";
import { messageOf } from "../../error-text.ts";
import { waitingDecisions } from "../../model/board/board-groups.ts";
import { answerSchema, contextSchema, decisionIdSchema, isOpen, labelsOf, optionsSchema, questionSchema, quotedLabels, sourceText, withdrawalReasonSchema, type AnswerSource, type Decision, type DecisionId, type Option } from "../../model/decision.ts";
import { commentIdSchema } from "../../model/feed/comment-id.ts";
import type { Comment } from "../../model/feed/comment.ts";
import { issueIdSchema, type IssueId } from "../../model/issue/issue.ts";
import { memoryContentSchema, memoryFileSchema, memoryVersionSchema } from "../../model/memory-file.ts";
import { AT_FORMS, parseAt, parseEvery, reminderIdSchema, reminderNoteSchema } from "../../model/reminder.ts";
import type { CoordinatorId, Role } from "../../model/role.ts";
import { askedQuestion, capQuestionsOf, isCapQuestion, type CapQuestion } from "../../model/verdict/rounds/cap.ts";
import { choiceOf } from "../../model/verdict/rounds/cap-choice.ts";
import { MAX_DETAILS, MAX_SUMMARY, PUSH_SHOWN, parsedWritten } from "../../model/chat/note.ts";
import { inlinedReferences } from "../../model/markdown.ts";
import { keptImages, type CopyImages } from "../attachments/kept-images.ts";
import type { Answer } from "../board/answer.ts";
import type { ChatQuestions } from "../chat/questions/chat-questions.ts";
import { cardOf } from "../chat/questions/question-card.ts";
import type { BoardReader } from "../board/board.ts";
import type { Inbox } from "../inbox/inbox.ts";
import { boardText } from "../issues/issue-text.ts";
import type { MemoryRoot } from "../memory/memory-files.ts";
import { replacedFileReadRefusal, replacedFileWriteRefusal } from "../memory/memory-upgrade.ts";
import type { Store } from "../store/store.ts";
import { capNextStep, openDecisionsText, remindersText, reminderText, updatesText } from "./inbox-text.ts";
import { catchUpText, readText, writeResult } from "./memory-text.ts";
import { failed, forManager, type ToolsBb } from "./tool-kit.ts";

const CATCH_UP = "crew_catch_up";
export const MEMORY_READ = "crew_memory_read";
const MEMORY_WRITE = "crew_memory_write";
const REMIND = "crew_remind";
const ASK_USER = "crew_ask_user";
const RECORD_ANSWER = "crew_record_answer";
const WITHDRAW_QUESTION = "crew_withdraw_question";
/** What crew_ask_user adds for a question on an issue from a manager with a chat. */
const POINTED = " The plugin posts one line in your chat pointing the user to it, so don't repeat it in crew_reply.";
const END_TURN = "crew_end_turn";

/** The most images one question shows. */
const QUESTION_IMAGES = { max: 6, scope: "one question", counted: "its context, details and options' details together", others: "refuse", relativePaths: "refuse" } as const;

/** What configure offers a regional manager of these tools. */
export const CREW_TOOLS = [CATCH_UP, MEMORY_READ, MEMORY_WRITE, REMIND, ASK_USER, RECORD_ANSWER, WITHDRAW_QUESTION, END_TURN];

type Deps = {
  store: Pick<Store, "roleOfThread" | "speaksInChat" | "issue" | "issues" | "agent" | "agents" | "handoff" | "check" | "reminders" | "insertReminder" | "cancelReminder" | "decision" | "decisions" | "insertDecision" | "comment" | "commentsOf" | "record" | "prOfBranch">;
  inbox: Pick<Inbox, "unread" | "markRead" | "settleDecision">;
  memory: MemoryRoot;
  board: Pick<BoardReader, "issues">;
  /** Stores an answer the user gave elsewhere, as one from its card is (board/answer.ts). */
  answer: Answer;
  /** Runs after a decision is asked, to show it on the regional manager's board. */
  onChange(id: CoordinatorId): void;
  /** Copies in the images a question shows (copy-in.ts imageCopier). */
  copyImages: CopyImages;
  /** Runs as the manager speaks to the user other than with crew_reply, ending a turn quietly or asking in its chat: its chat then posts none of that turn's words (chat/relay.ts). */
  spoke(id: CoordinatorId): Promise<void>;
  /** Shows a question asked on no issue as a card in the manager's chat. */
  chatQuestions: Pick<ChatQuestions, "present">;
};

export function registerCrewTools(bb: ToolsBb & { pluginId: string }, { store, inbox, memory, board, answer, onChange, copyImages, spoke, chatQuestions }: Deps): void {
  bb.agents.registerTool({
    name: CATCH_UP,
    description:
      "Catch up: returns every update since your last catch-up in full, each once (agents' handoffs, a done one with its verifier's verdict, agents that failed, wait on the user, stopped without a handoff or ended before their work was done, issues unblocked, pull requests, your reminders that came due, the user's answers to your questions, the user's comments on issues and your agents' replies there, and the user's memory edits and verification switch). Then your open work: the form of an issue's link, and every issue not Done or Canceled, in its lane (Needs you, In review, Verifying, Reviewing, In progress, Todo, Backlog), each sub-issue under its parent, with its agent and thread, what blocks it and what it blocks; how many issues are closed; the issues ready to start; the questions still waiting for the user; your reminders with their ids; GOAL.md and RULES.md whole, and any file the user edited since your last catch-up whole, each with its version; and your other memory files by name and size, without their text. issue_search finds any issue, open or closed, issue_read gives one whole, and crew_memory_read reads NOTES.md, CREW.md or any other file. Call it first on every wake.",
    presentation: { label: { pending: "Catching up", completed: "Caught up" }, icon: { glyph: "Workflow" } },
    parameters: z.object({}),
    execute: forManager(store, CATCH_UP, async (id, _, { signal }) => {
      // why read before the board is: every event returned is then older than the read, so what is said of it (a failure's cap question, what locks its issue) is in the read. One recorded during the read waits for the next catch-up, whose doorbell it rings.
      const before = new Set(inbox.unread(id).map((event) => event.id));
      // why caught: the updates and the memory are still worth reading when bb's thread list can't be.
      const read = await board.issues(id).catch((error: unknown) => ({ error: messageOf(error) }));
      // why read again: a catch-up overlapping this one may have returned some of them during the read, and each is returned once. Nothing is awaited from here to markRead.
      const unread = inbox.unread(id).filter((event) => before.has(event.id));
      const issues = "error" in read ? read : read.reads;
      const readOf = (issueId: IssueId) => ("error" in issues ? null : (issues.find(({ view }) => view.issue.id === issueId) ?? null));
      // why the board's own read when there is one: its decisions and its issues are one snapshot. Without it, closed issues can't be told, so every unanswered decision is listed.
      const decisions = "error" in read ? store.decisions(id) : read.decisions;
      const waiting = "error" in read ? decisions.filter(isOpen) : waitingDecisions(decisions, read.reads.map(({ view }) => ({ id: view.issue.id, status: view.status })));
      // why from this catch-up's updates: a file the user edited is shown whole when its update is returned, once, as every update is.
      const memoryText = catchUpText(memory.of(id), unread.flatMap(({ event }) => (event.kind === "memory-edited" ? [event.file] : [])));
      const updates = updatesText(unread, {
        titles: new Map(store.issues(id).map((issue) => [issue.id, issue.title])),
        handoff: store.handoff,
        check: store.check,
        agents: () => store.agents(id),
        decision: store.decision,
        comment: store.comment,
        // why the store when bb's thread list couldn't be read: there is no view for the record to agree with.
        record: (issueId) => readOf(issueId)?.record ?? store.record(id, issueId),
        view: (issueId) => readOf(issueId)?.view ?? null,
        capQuestions: (issueId) => capQuestionsOf(decisions, issueId),
        prOf: (branch) => store.prOfBranch(id, branch)?.snapshot ?? null,
        shown: (file) => memoryText.shown.has(file),
      });
      const text = `${updates}\n\n${boardText(issues, bb.pluginId)}\n\n${openDecisionsText(waiting)}\n\n${remindersText(store.reminders(id))}\n\n${memoryText.text}`;
      // why marked read only now, and not once the call was aborted: an answer nobody receives must leave its updates for the next catch-up.
      if (!signal.aborted) inbox.markRead(id, unread);
      return text;
    }),
  });

  bb.agents.registerTool({
    name: MEMORY_READ,
    description: "Read one memory file by its name in the memory folder, such as NOTES.md or notes/api.md. Returns its text and its version.",
    presentation: { label: { pending: "Reading memory", completed: "Read memory" }, icon: { glyph: "FileText" } },
    parameters: z.object({ file: memoryFileSchema }),
    execute: ({ file }, { threadId }) => {
      const role = store.roleOfThread(threadId);
      if (role === null) return failed(`${MEMORY_READ} is refused: this thread is not a regional manager, nor one of its agents or verifiers, so it has no memory to read. Carry on without it.`);
      const { text } = memory.of(memoryOwner(role)).read(file);
      const replaced = replacedFileReadRefusal(file, text !== null);
      if (replaced !== null) return failed(replaced);
      return text === null ? failed(`There is no memory file named ${file}.`) : readText(file, text);
    },
  });

  bb.agents.registerTool({
    name: MEMORY_WRITE,
    description:
      "Write one memory file whole, such as NOTES.md or notes/api.md. baseVersion is the version crew_catch_up or crew_memory_read last gave with that file's text, or null to create a new one. If the file changed since (the user edits these files too), nothing is written and you get its current text and version: merge your change into it and write again.",
    presentation: { label: { pending: "Writing memory", completed: "Wrote memory" }, icon: { glyph: "FileText" } },
    parameters: z.object({ file: memoryFileSchema, content: memoryContentSchema, baseVersion: memoryVersionSchema }),
    execute: forManager(store, MEMORY_WRITE, (id, { file, content, baseVersion }) => {
      const replaced = replacedFileWriteRefusal(file);
      return replaced === null ? writeResult(file, memory.of(id).write(file, content, baseVersion)) : failed(replaced);
    }),
  });

  bb.agents.registerTool({
    name: REMIND,
    description:
      "Set yourself a reminder instead of waiting or polling: when it comes due, the plugin wakes you with its note. Give note and at, and every to repeat it; or give only cancel to cancel one. Due reminders are checked once a minute. A repeating one that was missed several times (the server was down) wakes you once, then keeps its times. crew_catch_up lists your reminders with their ids.",
    presentation: { label: { pending: "Updating reminders", completed: "Updated reminders" }, icon: { glyph: "Clock" } },
    parameters: z.object({
      note: reminderNoteSchema.optional().describe("What to do when it comes due, in one line, such as \"check on BBP-1\". It wakes you as written. Required unless you give cancel."),
      at: z.string().optional().describe(`When it first comes due: ${AT_FORMS}. Required unless you give cancel.`),
      every: z.string().optional().describe('How often it comes due again after that, such as "30m", "2h" or "every 1d". Leave it out for a one-off.'),
      cancel: reminderIdSchema.optional().describe("The id of one of your reminders to cancel, such as r3. Give nothing else with it."),
    }),
    execute: forManager(store, REMIND, (id, { note, at, every, cancel }) => {
      if (cancel !== undefined) {
        if (note !== undefined || at !== undefined || every !== undefined) return failed(`${REMIND} either sets a reminder (note, at and every) or cancels one (cancel alone), not both.`);
        const cancelled = store.cancelReminder(id, cancel);
        return cancelled === null ? failed(`You have no reminder ${cancel}. crew_catch_up lists your reminders.`) : `Cancelled ${reminderText(cancelled)}. It won't wake you.`;
      }
      if (note === undefined || at === undefined) return failed(`${REMIND} needs a note and at to set a reminder, or cancel alone to cancel one.`);
      const now = Date.now();
      const dueAt = parseAt(at, now);
      if (!dueAt.ok) return failed(dueAt.error);
      const everyMs = every === undefined ? null : parseEvery(every);
      if (everyMs?.ok === false) return failed(everyMs.error);
      const reminder = store.insertReminder(id, { note, dueAt: dueAt.ms, everyMs: everyMs?.ms ?? null });
      return `Set ${reminderText(reminder)}. It wakes you with its note when it comes due; cancel it with ${REMIND} and cancel: "${reminder.id}".`;
    }),
  });

  bb.agents.registerTool({
    name: ASK_USER,
    description:
      "Ask the user to decide something only they can: a one-line question, the context they need to decide it, up to five short options with details on what each means, and the one you recommend if you have a view. About one of your issues, name it: the question goes into that issue's feed, where the user answers it with an option or in their own words, and flags the issue Needs you on their board, with the question as its line there, until they answer; when you have a chat, the plugin posts one line there pointing to it, with the issue's link and the question's first sentence, so don't repeat it in crew_reply. Answered, the question and its answer stay among the issue's decisions, with the context and the chosen option's details, which issue_read and the agents you start on it see. When you have a chat, a question about no one issue (what they meant, a preference, how they want you to work) leaves out issue: it shows in their chat as a question card, under a note: there context is the one line the user reads above the card, in one paragraph, as crew_reply's summary: why you ask first, since a push and the sidebar show only the first " + PUSH_SHOWN + " characters; " + MAX_SUMMARY + " as shown is the limit. details and each option's details fold under it; it takes at most four options there, and waits under Needs you on their board until they answer. Without a chat, every question names an issue: one no issue holds yet, such as one about a crew rule, goes on the issue whose work raised it, or on one you file for it first. Either way it returns at once and never blocks you: carry on with other work, or end your turn. Their answer wakes you, and crew_catch_up returns it with your question. crew_catch_up lists the questions still waiting, so don't ask one twice, and never ask inside crew_reply and wait. Not for an agent's own question or approval: that waits in the agent's thread, for the user.\n\nKeep the question to the decision itself, and put the background in context: why you ask, and what rides on the answer. Context and each option's details are Markdown, and may hold a table or one ```mermaid diagram each, an option's of up to 1,500 characters. Limits: context 4,000 characters; an option's details 3,000; all options' details together 8,000; an image's link doesn't count toward them. To show an image, such as each UI direction's capture, write it where it belongs in context or an option's details as Markdown, ![what it shows](/absolute/path.png): a PNG, JPEG, WebP or GIF of up to 10 MB in your environment or thread storage, at most 6 in one question. The plugin copies each in as you ask, so it shows as asked even once the file is gone; a missing file, a file whose bytes aren't one of those four types whatever its name, a larger file, a web address, a data: URI or a seventh image refuses the whole question, naming the image. Context, details and images are each optional: an option given as a plain string, or as { \"label\" } alone, has nothing to open, and the user answers with it at one press. Details, context and images are frozen with the question: if the facts change, withdraw it and ask again.",
    presentation: { label: { pending: "Asking the user", completed: "Asked the user" }, icon: { glyph: "MessageCircleQuestion" } },
    parameters: z.object({
      question: questionSchema.describe("What the user decides, in one line, such as \"Target main or release/2?\". It is the issue's line under Needs you, so the background goes in context."),
      // why no limit here: a question on an issue is held to contextSchema's, and one in the chat to a summary's, each with its own refusal (askedRefusal).
      context: z
        .string()
        .trim()
        .min(1, "A question's context can't be empty; leave it out instead")
        .optional()
        .describe(
          `Why you ask and what rides on the answer, in Markdown of up to 4,000 characters, with at most one \`\`\`mermaid diagram, and images as ![alt](/absolute/path.png). In your chat (no issue), it is one paragraph, why you ask first: a push and the sidebar show only the first ${PUSH_SHOWN} characters. ${MAX_SUMMARY} as shown is the limit, and the rest goes in details. Leave it out when the question says it all.`,
        ),
      details: z
        .string()
        .refine((text) => text.trim() !== "", "details is empty: leave it out, or write it.")
        .optional()
        .describe(`Only for a question in your chat (no issue): everything about it past context's one line, folded under it until the user opens it: reasoning, lists, tables, diagrams and images as ![alt](/absolute/path.png). Markdown of up to ${MAX_DETAILS.toLocaleString("en")} characters. Leave it out when context says it all.`),
      options: optionsSchema
        .default([])
        .describe(
          "Up to five answers to pick from. Each is its label, a few words on one line, alone as a string or with its details: Markdown on what choosing it means, up to 3,000 characters, with at most one ```mermaid diagram of up to 1,500, and images as ![alt](/absolute/path.png); all options' details together up to 8,000. Such as [{ \"label\": \"release/2\", \"details\": \"Ships Friday with the fix; main waits a week.\" }, \"main\"]. Leave it out when only their own words will do.",
        ),
      recommended: z.string().trim().optional().describe("The option you recommend, its label written exactly as in options, such as \"release/2\". It is recorded with the question, so issue_read and the agents on the issue see it. Leave it out when you have no view."),
      issue: issueIdSchema
        .optional()
        .describe("The issue the question is about, such as BBP-4: the question goes into its feed, flags it Needs you until the user answers, and is recorded among its decisions. Leave it out only for a question about no one issue, when you have a chat: it shows there as a card."),
    }),
    execute: forManager(store, ASK_USER, async (id, { question, context, details, options, recommended, issue }, { threadId }) => {
      if (issue !== undefined && store.issue(id, issue) === null) return failed(`You have no issue ${issue}. crew_catch_up lists your open issues, and issue_search finds any, open or closed.`);
      const unshown = issue === undefined ? (chatRefusal(store.speaksInChat(id), { question, options, recommended: recommended ?? null }) ?? contextRefusal(context, details, options)) : issueContextRefusal(context, details);
      if (unshown !== null) return failed(unshown);
      const refusal = recommended === undefined ? null : recommendedRefusal(options, recommended);
      if (refusal !== null) return failed(refusal);
      // why nothing read before this await is read again after it: an issue is never deleted, and the rest is this call's own input.
      const images = await keptImages(copyImages, threadId, id, [context ?? null, details ?? null, ...options.map((option) => option.details)], QUESTION_IMAGES);
      if ("refused" in images) return failed(`${ASK_USER} is refused and nothing was asked: an image in it can't be shown.\n${images.refused}`);
      // why before it is stored: the question speaks for this turn, so its words aren't posted too; a read that fails asks nothing, and the manager asks again.
      if (issue === undefined) await spoke(id);
      const kept = {
        context: context === undefined ? null : images.kept(context),
        details: details === undefined ? null : images.kept(details),
        options: options.map((option) => ({ ...option, details: option.details === null ? null : images.kept(option.details) })),
      };
      const decision = store.insertDecision(id, { question, ...kept, recommended: recommended ?? null, issueId: issue ?? null }, images.files, Date.now());
      onChange(id);
      // why read as the question is kept, with no await between: the store marked it for a pointer then, from the same chat (decision-rows.ts insertDecision).
      if (issue !== undefined) return `Asked the user ${decision.id} in ${issue}'s feed; ${issue} waits under Needs you on their board until they answer.${store.speaksInChat(id) ? POINTED : ""} Carry on with other work, or end your turn: their answer wakes you, and crew_catch_up returns it.`;
      // why not waited for: the card waits for the user, and the manager is never held by it.
      chatQuestions.present(id, decision.id);
      return `Asked the user ${decision.id} in their chat, as a question card after any you asked before; it also waits under Needs you on their board until they answer. Carry on with other work, or end your turn: their answer wakes you, and crew_catch_up returns it. Don't repeat the question in crew_reply.`;
    }),
  });

  bb.agents.registerTool({
    name: RECORD_ANSWER,
    description:
      "Record the user's answer to one of your open questions when they gave it to you in your thread or in a comment on its issue instead of its card: it leaves Needs you, and its issue's feed shows where they answered. Give their answer in their own words, never one they didn't give. The plugin's question at an issue's cap takes one of its options, as written. An answer can't be changed once recorded. Recording it doesn't wake you: act on it now.",
    presentation: { label: { pending: "Recording the user's answer", completed: "Recorded the user's answer" }, icon: { glyph: "MessageSquare" } },
    parameters: z.object({
      decision: decisionIdSchema.describe("The question, such as d7, as crew_catch_up's Decisions lists it."),
      answer: answerSchema.describe("The user's answer, in their words."),
      source: answerFromSchema.describe('Where they gave it: "chat" for your thread, or the id of their comment on the question\'s issue, such as "m4".'),
    }),
    execute: forManager(store, RECORD_ANSWER, async (id, { decision, answer: text, source: from }) => {
      const asked = store.decisions(id).find((each) => each.id === decision);
      if (asked === undefined) return failed(`You have no question ${decision}. crew_catch_up lists those still waiting.`);
      const source: AnswerSource = from === "chat" ? { kind: "chat" } : { kind: "comment", commentId: from };
      const refusal = settledRefusal(RECORD_ANSWER, asked) ?? sourceRefusal(asked, source, (issueId) => store.commentsOf(id, issueId)) ?? capAnswerRefusal(asked, text);
      if (refusal !== null) return failed(refusal);
      const answered = await answer(id, decision, text, source);
      switch (answered.kind) {
        case "answered":
          return recordedText(asked, source, (question) => capNextStep(question, { record: (issueId) => store.record(id, issueId), view: () => answered.view, agents: () => store.agents(id) }), store.decision);
        case "already-settled":
          return failed(settledRefusal(RECORD_ANSWER, store.decision(decision) ?? asked) ?? `${RECORD_ANSWER} is refused: ${decision} was settled meanwhile.`);
        case "unknown":
          return failed(`You have no question ${decision}. crew_catch_up lists those still waiting.`);
        case "lapsed":
          return failed(`${RECORD_ANSWER} is refused: ${answered.text}`);
        case "changing":
          return failed(`${RECORD_ANSWER} is refused: ${decision} wasn't recorded, as its issues kept changing while they were read. Try again.`);
        default:
          return answered satisfies never;
      }
    }),
  });

  bb.agents.registerTool({
    name: WITHDRAW_QUESTION,
    description:
      "Withdraw one of your open questions that no longer needs an answer: it was superseded, decided otherwise, or its issue's plan changed. It leaves Needs you, and stays among its issue's decisions as withdrawn, with your reason. The plugin's question at an issue's cap is the user's to answer: this refuses it.",
    presentation: { label: { pending: "Withdrawing the question", completed: "Withdrew the question" }, icon: { glyph: "MessageSquare" } },
    parameters: z.object({
      decision: decisionIdSchema.describe("The question, such as d7, as crew_catch_up's Decisions lists it."),
      reason: withdrawalReasonSchema.describe('Why it no longer needs an answer, in one line, such as "Superseded by d12".'),
    }),
    execute: forManager(store, WITHDRAW_QUESTION, (id, { decision, reason }) => {
      const asked = store.decisions(id).find((each) => each.id === decision);
      if (asked === undefined) return failed(`You have no question ${decision}. crew_catch_up lists those still waiting.`);
      if (asked.cap !== null) return failed(`${WITHDRAW_QUESTION} is refused: ${decision} is the plugin's question at ${asked.issueId ?? "its issue"}'s cap, which the user decides. If they answered it in your thread or a comment, record it with ${RECORD_ANSWER}.`);
      const refusal = settledRefusal(WITHDRAW_QUESTION, asked);
      if (refusal !== null) return failed(refusal);
      const settled = inbox.settleDecision(id, decision, { kind: "withdrawn", reason, at: Date.now() });
      if (settled !== "settled") return failed(settledRefusal(WITHDRAW_QUESTION, store.decision(decision) ?? asked) ?? `${WITHDRAW_QUESTION} is refused: ${decision} was settled meanwhile.`);
      const where = asked.issueId === null ? "" : `, and ${asked.issueId}'s feed shows it withdrawn, with your reason`;
      return `Withdrew ${decision}: it has left Needs you on their board${where}. It takes no answer now: if it matters again, ask anew with ${ASK_USER}.`;
    }),
  });

  // why no other side effect: the turn ends when the provider stops writing. Codex stops by itself; on
  // Claude Code a PostToolUse hook returning {"continue": false} for this tool ends it (BBP-20).
  // Stopping the thread instead would leave a "Stopped manually" row and cold-start the next wake.
  bb.agents.registerTool({
    name: END_TURN,
    description:
      "End a turn that changes nothing for the user, instead of replying: a wake you expected, one for something the user did themselves, or one that only confirms work under way. Do your bookkeeping first, then call it last, with the reason in one line, such as \"BBP-4's CI passed; its agent is still shipping it\". After it, write nothing: no text, no whitespace and no other tool call.",
    presentation: { label: { pending: "Ending the turn", completed: "Ended the turn" }, icon: { glyph: "CircleCheck" } },
    parameters: z.object({ reason: z.string().min(1).max(200).describe("Why nothing here needs the user, in one line.") }),
    execute: forManager(store, END_TURN, async (id, { reason }) => {
      await spoke(id);
      return `${reason}\n\nYour turn is over. Write nothing more: no text, no whitespace and no other tool call.`;
    }),
  });
}

/** Why `recommended` can't be the question's recommended option, or null when it can: it must be one of the options, as written. */
function recommendedRefusal(options: readonly Option[], recommended: string): string | null {
  if (labelsOf(options).includes(recommended)) return null;
  if (options.length === 0) return `${ASK_USER} is refused: recommended "${recommended}" names no option, and the question offers none. Give options, or leave recommended out.`;
  return `${ASK_USER} is refused: recommended "${recommended}" is not one of the options, ${quotedLabels(options)}. Give one of them as written, or leave recommended out.`;
}

/**
 * Why a question on no issue can't be asked: the manager has no chat to show it in, or bb's card
 * can't show it, which bb is never asked to try. null when it can.
 */
function chatRefusal(hasChat: boolean, asked: Parameters<typeof cardOf>[0]): string | null {
  if (!hasChat) return `${ASK_USER} is refused and nothing was asked: you have no chat, so every question goes into the feed of the issue it is about. Name that issue in issue, or file one for it with issue_create first and name it.`;
  const card = cardOf(asked);
  return "refused" in card ? `${ASK_USER} is refused and nothing was asked: the question card in the user's chat can't show it.\n${card.refused}` : null;
}

/**
 * Why a question in the chat can't show as asked; null: it can. Its context is the one line the
 * user reads above the card, checked as crew_reply's summary is, and the rest folds under it: its
 * details and its options' details, which need that line above them.
 */
function contextRefusal(context: string | undefined, details: string | undefined, options: readonly Option[]): string | null {
  if (context === undefined) return details === undefined && options.every((option) => option.details === null) ? null : `${ASK_USER} is refused and nothing was asked: in your chat, details and each option's details fold under context, the one line the user reads above the card. Write context.`;
  // why its references written inline first: a link's definition is a block of its own, and the chat shows the context with each written inline (question-card.ts contextNote).
  const note = parsedWritten({ summary: inlinedReferences(context), visual: null, details: details ?? null }, "context");
  return "refused" in note ? `${ASK_USER} is refused and nothing was asked:\n${note.refused}` : null;
}

/**
 * Why a question on an issue can't be asked as written; null: it can. Its feed shows the context
 * whole, so nothing folds: details are refused, and the context is held to its own limits.
 */
function issueContextRefusal(context: string | undefined, details: string | undefined): string | null {
  if (details !== undefined) return `${ASK_USER} is refused and nothing was asked: details fold under context only in your chat, for a question on no issue. On an issue, put them in context, which its feed shows whole.`;
  const parsed = context === undefined ? null : contextSchema.safeParse(context);
  return parsed?.success === false ? `${ASK_USER} is refused and nothing was asked: ${parsed.error.issues.map(({ message }) => message).join("; ")}.` : null;
}

/** Whose memory a role reads. why the return type: a new role kind fails to compile here until it is given one. */
function memoryOwner(role: Role): CoordinatorId {
  switch (role.kind) {
    case "coordinator":
    case "chat":
    case "agent":
    case "verifier":
    case "reviewer":
      return role.coordinatorId;
  }
}

/** Where an answer came from, as crew_record_answer takes it: "chat", or the id of the user's comment. */
const answerFromSchema = z.union([z.literal("chat"), commentIdSchema]);

/** Why `tool` can't settle `asked`: it was answered or withdrawn already, and stays so; null while it is open. */
function settledRefusal(tool: string, { id, outcome }: Decision): string | null {
  if (outcome === null) return null;
  const how = outcome.kind === "answered" ? `already answered ${sourceText(outcome.source)}` : `withdrawn (${outcome.reason})`;
  return `${tool} is refused: ${id} was ${how}, and that can't be changed.`;
}

/**
 * Why the answer can't be recorded from `source`: a comment must be the user's, on the question's
 * issue. null when it can, as from chat always.
 */
function sourceRefusal({ id, issueId }: Decision, source: AnswerSource, comments: (issueId: IssueId) => readonly Comment[]): string | null {
  if (source.kind !== "comment") return null;
  const refused = `${RECORD_ANSWER} is refused: `;
  if (issueId === null) return `${refused}${id} names no issue, so no comment holds its answer. Give source "chat" if they answered in your thread.`;
  const comment = comments(issueId).find((each) => each.id === source.commentId);
  if (comment === undefined) return `${refused}${issueId} has no comment ${source.commentId}. issue_read gives every comment on it by its id.`;
  if (comment.author.kind !== "user") return `${refused}${source.commentId} on ${issueId} isn't the user's, so it holds no answer of theirs. Name the user's comment that answers ${id}.`;
  return null;
}

/** Why `text` can't answer the plugin's question at a cap: it names none of its choices as written (cap-choice.ts choiceOf). null when it does, or for any other question. */
function capAnswerRefusal({ id, cap, issueId, options }: Decision, text: string): string | null {
  if (cap === null || choiceOf(options, text) !== null) return null;
  return `${RECORD_ANSWER} is refused: ${id} is the plugin's question at ${issueId ?? "its issue"}'s cap, and the plugin reads an answer to it only as one of its choices, as written: ${quotedLabels(options)}. Give the one the user chose; if their words choose none, reply to them instead.`;
}

/** What recording the answer to `asked` from `source` did, and, for the plugin's question at a cap, what their choice leaves to do (`capStep`, inbox-text.ts capNextStep). */
function recordedText(asked: Decision, source: AnswerSource, capStep: (question: CapQuestion) => string, decision: (id: DecisionId) => Decision | null): string {
  const { id, issueId } = asked;
  const where = sourceText(source);
  if (issueId === null) return `Recorded the user's answer to ${id}, given ${where}; it has left Needs you on their board. Act on it now: recording it doesn't wake you.`;
  const recorded = `Recorded the user's answer to ${id}, given ${where}: it has left Needs you on their board, and ${issueId}'s feed shows it answered ${where}.`;
  if (!isCapQuestion(asked)) return `${recorded} It stays among ${issueId}'s decisions, which issue_read and the agents you start on it see. Act on it now: recording it doesn't wake you.`;
  return `${recorded} ${capStep(askedQuestion(decision(id)))}`;
}
