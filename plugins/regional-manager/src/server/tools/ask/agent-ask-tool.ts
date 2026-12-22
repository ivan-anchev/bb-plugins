import { z } from "zod";
import { contextSchema, optionsSchema, questionSchema } from "../../../model/decision.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { CopyImages } from "../../attachments/kept-images.ts";
import type { IssueTurns } from "../../issues/issue-turns.ts";
import type { Store } from "../../store/store.ts";
import { agentOf, failed, refusedBusy, type ToolsBb } from "../tool-kit.ts";
import { recommendedRefusal, withKeptImages } from "./question.ts";

export const AGENT_ASK = "agent_ask_user";

type Deps = {
  store: Pick<Store, "roleOfThread" | "agent" | "insertDecision">;
  turns: IssueTurns;
  copyImages: CopyImages;
  onChange(id: CoordinatorId): void;
};

export function registerAgentAskTool(bb: ToolsBb, { store, turns, copyImages, onChange }: Deps): void {
  bb.agents.registerTool({
    name: AGENT_ASK,
    description: `Ask the user something only they can answer about your issue: an approval for a command you were refused or won't run without them (a release, a merge, a push to a shared branch), a choice your brief leaves open, or a fact you can't find. The question goes into your issue's feed and puts your issue under Needs you on the user's board, with the question as its line, until they answer, even once your issue is Done. Their answer wakes your regional manager, which is told to pass it on to you as a message. It returns at once: after it, end your turn, and don't ask in your chat and wait, where the user never sees it. Ask one question at a time; put the background in context.`,
    presentation: { label: { pending: "Asking the user", completed: "Asked the user" }, icon: { glyph: "MessageCircleQuestion" } },
    parameters: z.object({
      question: questionSchema.describe('What the user decides, in one line, such as "Merge #436 and release 0.74.0?". It is your issue\'s line under Needs you, so the background goes in context.'),
      context: contextSchema.optional().describe("Why you ask and what rides on the answer, such as the command you were refused and what it would do, in Markdown of up to 4,000 characters, with images as ![alt](/absolute/path.png). Leave it out when the question says it all."),
      options: optionsSchema.default([]).describe('Up to five answers to pick from, each a few words on one line, alone as a string or as { "label", "details" }. Leave it out when only their own words will do.'),
      recommended: z.string().trim().optional().describe("The option you recommend, its label written exactly as in options. Leave it out when you have no view."),
    }),
    execute: async ({ question, context, options, recommended }, { threadId }) => {
      const role = store.roleOfThread(threadId);
      if (role?.kind !== "agent") return failed(`${AGENT_ASK} is refused: only an agent of a regional manager asks the user with it, and this thread is not one. Carry on without it.`);
      const { coordinatorId, issueId } = agentOf(store, role);
      const refusal = recommendedRefusal(AGENT_ASK, options, recommended ?? null);
      if (refusal !== null) return failed(refusal);
      const kept = await withKeptImages(copyImages, threadId, coordinatorId, AGENT_ASK, { question, context: context ?? null, details: null, options, recommended: recommended ?? null });
      if ("refused" in kept) return failed(kept.refused);
      const asked = await turns.run(coordinatorId, issueId, async () => {
        const agent = agentOf(store, role);
        if (agent.ended !== null) return { ended: agent.ended.how } as const;
        return { decision: store.insertDecision(coordinatorId, { ...kept.asked, issueId, askedBy: agent.id }, kept.files, Date.now()) } as const;
      });
      if ("busy" in asked) return refusedBusy(AGENT_ASK, asked);
      if ("ended" in asked) return failed(`${AGENT_ASK} is refused and nothing was asked: you no longer hold ${issueId} (you were ${asked.ended}). Stop here.`);
      onChange(coordinatorId);
      return `Asked the user ${asked.decision.id} in ${issueId}'s feed; ${issueId} waits under Needs you on their board until they answer. Their answer wakes your regional manager, which is told to pass it on to you. End your turn now: don't wait for it here.`;
    },
  });
}
