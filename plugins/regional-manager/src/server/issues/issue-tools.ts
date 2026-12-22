// The regional manager's issue tools: issue_create, issue_update, issue_read and issue_search. An
// issue is the unit of work; its status is derived from what its agents did, and the manager writes
// only its plan, where it rests, its two closing acts, and the accept of a failure as it is.
import type { PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { messageOf } from "../../error-text.ts";
import { decisionTextSchema } from "../../model/decision.ts";
import { requestedExecutionSchema } from "../../model/agent/execution.ts";
import { briefSchema, descriptionSchema, doneCriteriaSchema, issueIdSchema, managerStatusSchema, restSchema, titleSchema, type Issue, type IssueId } from "../../model/issue/issue.ts";
import { jiraTicketSchema } from "../../model/issue/jira/jira-ticket.ts";
import { kindSchema } from "../../model/issue/kind.ts";
import { ONE_LINE } from "../../model/one-line.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Store } from "../store/store.ts";
import { failed, forManager, type ToolsBb } from "../tools/tool-kit.ts";
import { filedText, updatedText } from "./issue-text.ts";
import type { Issues } from "./issues.ts";
import { relatedText, searchText } from "./search/search-text.ts";

const CREATE = "issue_create";
const UPDATE = "issue_update";
const READ = "issue_read";
const SEARCH = "issue_search";

/** What configure offers a regional manager of these tools. */
export const ISSUE_TOOLS = [CREATE, UPDATE, READ, SEARCH];

type Deps = { store: Pick<Store, "roleOfThread" | "issue">; issues: Pick<Issues, "create" | "update" | "read" | "search"> };

/** A search's words: one line, short enough to be words, not a pasted brief. */
const QUERY = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .regex(ONE_LINE, "A query is one line")
  .describe('Words or an issue id, such as "gitlab review comments" or "BBP-59".');

const VERIFIER = requestedExecutionSchema.describe(
  "What checks this issue's done handoffs: a provider and a model bb can run, and optionally a reasoning level. Left out, the plugin picks one independent of the agent.",
);

const REVIEWER = requestedExecutionSchema.describe(
  "What reviews this issue's done handoffs' diffs before its verifier checks them: a provider and a model bb can run where its agent works (on bb's primary machine while no agent holds the issue), and optionally a reasoning level. Any such model is taken, the agent's or the verifier's included, and reviews as named; where bb can't run it when a review comes, no review is had, and the verdict says why. Left out, the plugin picks one independent of the agent and the verifier. A research issue may name one, unused until it is build work.",
);

const JIRA = jiraTicketSchema.describe(
  "The Jira ticket the work was started from: its key, such as ABC-1234, and its link, <site>/browse/<key> over https, such as https://acme.atlassian.net/browse/ABC-1234. The Board shows the key as a badge that opens the link; the plugin never calls Jira.",
);

/** The most issues one issue depends on, or one change adds or removes. */
const MAX_DEPENDENCIES = 20;

const DEPENDS_ON = z
  .array(issueIdSchema)
  .max(MAX_DEPENDENCIES)
  .describe(
    "Issues that must be Done or Canceled before this one is ready, such as [\"BBP-2\"]. It informs and never refuses: an agent can still start on it, and nothing of those issues reaches its agent but what its brief names. A dependency that would close a cycle is refused.",
  );

const PARENT = issueIdSchema.describe(
  "The issue this one is a sub-issue of, one level deep. A parent never has an agent: start agents on its sub-issues, and its status rolls up from theirs. Its dependencies block them. A build parent holds build and research sub-issues; a research parent holds research ones only.",
);

export function registerIssueTools(bb: ToolsBb & { pluginId: string }, { store, issues }: Deps): void {
  /** The tool runs on one of the caller's issues; an id it has none by is refused. */
  function forIssue<Input extends { id: IssueId }>(tool: string, run: (issue: Issue, input: Input) => PluginAgentToolResult | Promise<PluginAgentToolResult>) {
    return forManager<Input>(store, tool, (id: CoordinatorId, input) => {
      const issue = store.issue(id, input.id);
      return issue === null ? failed(`You have no issue ${input.id}. crew_catch_up lists your open issues, and issue_search finds any, open or closed.`) : run(issue, input);
    });
  }

  bb.agents.registerTool({
    name: CREATE,
    description:
      "File an issue: one piece of the work, done by an agent you start on it with agent_start. Its id is your project's key and its number, as BBP-1, BBP-2…, and it rests in Todo, or in Backlog when you are proposing it and waiting for the user. kind decides what its agent hands off and how it is checked: build is code on a branch, reviewed by a reviewer and verified by an independent verifier, either of which you may name (reviewer, verifier); research is a report (a probe, spike, investigation or design) that nothing verifies, Done as its agent hands it off. A brief, and a build issue's doneCriteria, may wait until you start its agent. To split work, file sub-issues under it with parent. Its result names up to three earlier issues that may bear on it.",
    presentation: { label: { pending: "Filing an issue", completed: "Filed an issue" }, icon: { glyph: "Workflow" } },
    parameters: z.strictObject({
      kind: kindSchema.describe(
        "build: code on its own branch, checked by a verifier against the done-criteria. research: a report saved in your memory as reports/<issue id>.md; its doneCriteria are the questions it answers, and nobody judges them. It can't change once an agent has started.",
      ),
      title: titleSchema.describe("A short name for the piece of work; it titles its agent's thread."),
      description: descriptionSchema.describe("What it is about, in plain words, for the user: the board shows it."),
      brief: briefSchema.optional().describe("Everything its agent needs to start without asking: the goal, the context, the constraints, where to look. Required before an agent starts."),
      doneCriteria: doneCriteriaSchema
        .optional()
        .describe(
          "Up to 12. A build issue's: each checkable by running something (a test, a command and its output, a page that shows a thing), at least one before an agent starts. A research issue's: the questions its report answers, none or more.",
        ),
      status: restSchema.optional().describe("todo (the default): ready to start. backlog: not planned yet, as when you propose it and wait for the user."),
      verifier: VERIFIER.optional().describe(`${VERIFIER.description} A research issue has none.`),
      reviewer: REVIEWER.optional(),
      jira: JIRA.optional(),
      parent: PARENT.optional(),
      dependsOn: DEPENDS_ON.optional(),
    }),
    execute: forManager(store, CREATE, async (id, { brief, doneCriteria, status, jira, parent, dependsOn, ...plan }) => {
      const filed = await issues.create(id, { ...plan, brief: brief ?? null, doneCriteria: doneCriteria ?? [], jira: jira ?? null, rest: status ?? "todo", parentId: parent ?? null, dependsOn: dependsOn ?? [] });
      if ("refused" in filed) return failed(filed.refused);
      const related = await relatedNote(id, filed.issue);
      return [filedText(filed.issue, filed.blockedBy, bb.pluginId), ...(related === null ? [] : [related])].join("\n\n");
    }),
  });

  /**
   * The earlier issues sharing words with a new issue's title, or null when none does. why caught:
   * the issue is filed whatever this read does, so a failed read must not read as a failed filing.
   */
  async function relatedNote(id: CoordinatorId, issue: Issue): Promise<string | null> {
    try {
      const found = await issues.search(id, issue.title);
      return relatedText(found.filter(({ searchable }) => searchable.read.view.issue.id !== issue.id));
    } catch (error) {
      return `Earlier issues that may bear on it weren't looked up: reading your issues from bb failed (${messageOf(error)}). Look for them with issue_search.`;
    }
  }

  bb.agents.registerTool({
    name: UPDATE,
    description:
      "Change one of your issues: its kind (only before any agent has started on it), title, description, brief, done-criteria, verifier, reviewer, Jira ticket (jira), parent or dependencies (dependsOn: add and remove), or where it stands. status: backlog or todo rests an issue no agent holds (and reopens a canceled one); canceled closes one no agent holds, and a parent only once its sub-issues are closed; done accepts one that is In review (a build parent is once its sub-issues are closed and merged while verification is off; with it on, its final check passing makes it Done; a research issue never is: its agent's done handoff makes it Done, and a research parent is Done with its last sub-issue); in-review, only with a decision saying why, accepts as it is a build issue whose latest verdict failed on review findings alone (every criterion passed, on a clean tree, and CI didn't fail), or, once the user chose Accept as is at its cap of failed verifications, failed on anything: it reads In review, \"Accepted with follow-ups\", until its pull request merges, which makes it Done, and what it was accepted with, its failed criteria, CI failure, must-fix findings and blocking defects among the findings its rounds held, is filed as one follow-up in Backlog (\"Accepted as is\" when it leaves nothing to file). While the plugin's question at the issue's cap is open, the accept is refused: it is the user's call there. Every other status is the plugin's to say, from what its agents did. A build issue's verifier change applies from its next done handoff on, or a parent's from its next final check; verifier: null lets the plugin pick again, and drops the one named when the issue becomes research. A reviewer change applies from its next done handoff on, on any model bb can run where its agent works, the agent's or the verifier's included; reviewer: null lets the plugin pick again. A status or dependency change that makes issues ready says so: \"Now ready: BBP-3\". decision records what was decided about the issue on it, with the time: the issue's decisions are where its calls live, with the user's answers to questions naming it, and issue_read and every agent you start on it see them. An update may carry a decision alone.",
    presentation: { label: { pending: "Updating an issue", completed: "Updated an issue" }, icon: { glyph: "Workflow" } },
    parameters: z.strictObject({
      id: issueIdSchema,
      kind: kindSchema.optional(),
      title: titleSchema.optional(),
      description: descriptionSchema.optional(),
      brief: briefSchema.optional(),
      doneCriteria: doneCriteriaSchema.optional(),
      reworded: z
        .array(z.strictObject({ was: z.number().int().min(1).describe("Its place among the criteria before this change, from 1."), now: z.number().int().min(1).describe("Its place among doneCriteria as given here, from 1.") }))
        .max(12)
        .optional()
        .describe(
          "With doneCriteria: each criterion you reworded, so the issue's tab shows the verdicts on its earlier words as its own. Name only rewordings of one criterion: a criterion you add, or one whose meaning changed, starts with no verdicts. Leave it out when you reword none.",
        ),
      status: managerStatusSchema.optional(),
      verifier: VERIFIER.nullable().optional(),
      reviewer: REVIEWER.nullable().optional(),
      jira: JIRA.nullable().optional().describe(`${JIRA.description} null drops the one set.`),
      parent: PARENT.nullable().optional().describe(`${PARENT.description} null makes it top-level again.`),
      dependsOn: z
        .strictObject({ add: DEPENDS_ON.default([]), remove: z.array(issueIdSchema).max(MAX_DEPENDENCIES).default([]).describe("Issues it no longer depends on.") })
        .optional()
        .describe("Change what it depends on: add issues to wait for, remove ones it no longer waits for."),
      decision: decisionTextSchema
        .optional()
        .describe("What was decided about this issue and why, in a line or a few. It is added to the issue's decisions with the time, oldest first, and never replaces one: where a later decision changes an earlier one, say so."),
    }),
    execute: forIssue(UPDATE, async (issue, { id: _, parent, ...change }) => {
      const updated = await issues.update(issue, { ...change, ...(parent === undefined ? {} : { parentId: parent }) });
      if ("refused" in updated) return failed(updated.refused);
      return updatedText(issue, updated, bb.pluginId);
    }),
  });

  bb.agents.registerTool({
    name: READ,
    description:
      "Read one of your issues whole: its status and why, what blocks it, its description, brief and done-criteria, its parent and sub-issues, what it depends on and what it blocks, its decisions (the user's answers to questions naming it and those you recorded), the reviewer and verifier named, the Jira ticket it was started from, each agent with what it runs on, every handoff with its verdict, whether a check of one is in flight (message its agent only once none is), every comment on it whole by its id, and its agent's latest answer.",
    presentation: { label: { pending: "Reading an issue", completed: "Read an issue" }, icon: { glyph: "FileText" } },
    parameters: z.object({ id: issueIdSchema }),
    execute: forIssue(READ, (issue) => issues.read(issue)),
  });

  bb.agents.registerTool({
    name: SEARCH,
    description:
      "Find your issues, open or closed, by words or an id: what was done, decided, tried or rejected before. It searches each issue's title, description, headline, decisions and its agents' handoff summaries, and returns up to 12, best first, one line each: its kind, status and parent, how it stands or ended, its report's file, how many decisions it has, and the decision or handoff summary a word matched in when its line doesn't show that word. A word of four letters or more also finds the words it begins. Read one whole with issue_read. Search before you plan new work, brief an agent on work like earlier work, or tell the user what was done before.",
    presentation: { label: { pending: "Searching issues", completed: "Searched issues" }, icon: { glyph: "Search" } },
    parameters: z.object({ query: QUERY }),
    execute: forManager(store, SEARCH, async (id, { query }) => searchText(query, await issues.search(id, query))),
  });
}
