// The Board's RPC, for a started regional manager: its read, what of it needs the user, its verification
// switch, whether it shows its empty statuses, and the user's answers to its decisions; and its open work, published to other plugins.
import { experimental_PluginRpcRefusal as Refusal, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract, publishedContract } from "../../contract.ts";
import { openIssues } from "../../model/board/open-issues.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Inbox } from "../inbox/inbox.ts";
import type { Store } from "../store/store.ts";
import type { Answer } from "./answer.ts";
import type { BoardReader } from "./board.ts";

type Deps = {
  store: Pick<Store, "coordinator" | "setShowEmptyStatuses">;
  board: Pick<BoardReader, "read" | "needsYou" | "openIssues">;
  inbox: Pick<Inbox, "setVerify">;
  /** Stores the user's answer from a question's card (answer.ts). */
  answer: Answer;
  /** The board reads with boardTag; showing or hiding its empty statuses makes it stale. */
  refreshBoard(id: CoordinatorId): void;
};

type BoardMethods = "board" | "needsYou" | "setVerify" | "setShowEmptyStatuses" | "answerDecision";

export function boardHandlers({ store, board, inbox, answer, refreshBoard }: Deps): PluginRpcHandlers<Pick<typeof coordinatorContract, BoardMethods>> {
  // why refuse an unknown id, or one not started: it would read as a board with no issues, and one not started has no board.
  const started = (id: CoordinatorId): boolean => store.coordinator(id) !== null;
  function known(id: CoordinatorId): CoordinatorId {
    if (!started(id)) throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
    return id;
  }

  return {
    board: ({ coordinatorId }) => board.read(known(coordinatorId)),

    // why no issue needs the user for an unknown id, or one not started, rather than a refusal: the keys come from the coordinators read, and one refusal would fail every key read with it.
    needsYou: async ({ keys }) => Object.fromEntries(await Promise.all(keys.map(async (id) => [id, started(id) ? await board.needsYou(id) : 0] as const))),

    setVerify: ({ coordinatorId, verify }) => {
      inbox.setVerify(known(coordinatorId), verify);
      return {};
    },

    setShowEmptyStatuses: ({ coordinatorId, show }) => {
      store.setShowEmptyStatuses(known(coordinatorId), show);
      refreshBoard(coordinatorId);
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

/** Each board's open work, for another plugin. why none for an unknown id, or one not started, as needsYou: one refusal would fail every key read with it. */
export function openIssuesHandler({ store, board }: Pick<Deps, "store" | "board">): PluginRpcHandlers<Pick<typeof publishedContract, "openIssues">> {
  return {
    openIssues: async ({ keys }) => Object.fromEntries(await Promise.all(keys.map(async (id) => [id, store.coordinator(id) === null ? openIssues([], []) : await board.openIssues(id)] as const))),
  };
}
