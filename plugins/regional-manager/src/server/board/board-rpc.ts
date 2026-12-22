import { experimental_PluginRpcRefusal as Refusal, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract, publishedContract } from "../../contract.ts";
import { openIssues } from "../../model/board/open-issues.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Inbox } from "../inbox/inbox.ts";
import type { Store } from "../store/store.ts";
import type { Answer } from "./answer.ts";
import type { BoardReader } from "./board.ts";
import type { NeedsYouCounts } from "./needs-you.ts";

type Deps = {
  store: Pick<Store, "startOf">;
  board: Pick<BoardReader, "read" | "openIssues">;
  needsYou: Pick<NeedsYouCounts, "count">;
  inbox: Pick<Inbox, "setVerify">;
  answer: Answer;
};

type BoardMethods = "board" | "needsYou" | "setVerify" | "answerDecision";

export function boardHandlers({ store, board, needsYou, inbox, answer }: Deps): PluginRpcHandlers<Pick<typeof coordinatorContract, BoardMethods>> {
  const started = (id: CoordinatorId): boolean => store.startOf(id)?.kind === "started";
  function known(id: CoordinatorId): CoordinatorId {
    if (!started(id)) throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
    return id;
  }

  return {
    board: ({ coordinatorId }) => board.read(known(coordinatorId)),

    needsYou: async ({ keys }) => Object.fromEntries(await Promise.all(keys.map(async (id) => [id, started(id) ? await needsYou.count(id) : 0] as const))),

    setVerify: ({ coordinatorId, verify }) => {
      inbox.setVerify(known(coordinatorId), verify);
      return {};
    },

    answerDecision: async ({ coordinatorId, decisionId, answer: text }) => {
      const answered = await answer(known(coordinatorId), decisionId, text, { kind: "feed" });
      switch (answered.kind) {
        case "answered":
          return {};
        case "already-settled":
          throw new Refusal({ code: "conflict", message: `${decisionId} was already answered or withdrawn; an answer can't be changed.` });
        case "unknown":
          throw new Refusal({ code: "not_found", message: `This regional manager has no decision ${decisionId}.` });
        case "lapsed":
          throw new Refusal({ code: "conflict", message: answered.text });
        case "changing":
          throw new Refusal({ code: "conflict", message: `${decisionId} wasn't answered: the issues kept changing while they were read. Try again.` });
        default:
          return answered satisfies never;
      }
    },
  };
}

export function openIssuesHandler({ store, board }: Pick<Deps, "store" | "board">): PluginRpcHandlers<Pick<typeof publishedContract, "openIssues">> {
  return {
    openIssues: async ({ keys }) => Object.fromEntries(await Promise.all(keys.map(async (id) => [id, store.startOf(id)?.kind === "started" ? await board.openIssues(id) : openIssues([], [])] as const))),
  };
}
