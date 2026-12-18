// A question waiting for the user that names no issue, under Needs you: one a regional manager with a
// chat asked there, about no one issue, or one asked before every question had to name an issue, so
// no issue's feed holds it. Its row has the manager's avatar in the 30 slot and the question across
// the id and title columns, up to two lines. Pressing it opens the manager's chat and shows the
// question's card there again, as it is after Stop set it aside; a manager with no chat has its
// thread opened, where the user tells it their answer and it records that with crew_record_answer.
// Answered, it leaves the board.
import "./row/row-box.css";
import { experimental_useRpcMutation, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { Ref } from "react";
import { coordinatorContract as contract } from "../../../contract.ts";
import type { UnfiledQuestion } from "../../../model/board/board-groups.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { AvatarBlob } from "../../profile/avatar.tsx";
import { useManager } from "../../profile/use-manager.ts";

type UnfiledQuestionRowProps = { ref: Ref<HTMLButtonElement>; coordinatorId: CoordinatorId; decision: UnfiledQuestion };

export function UnfiledQuestionRow({ ref, coordinatorId, decision }: UnfiledQuestionRowProps) {
  const navigate = useBbNavigate();
  const manager = useManager(coordinatorId);
  const show = experimental_useRpcMutation({ contract, method: "showQuestion" });
  const profile = manager?.profile ?? null;
  // why possibly none: the plugin's read of its managers may not have answered yet.
  const started = manager?.kind === "started" ? manager : null;
  const name = profile?.name ?? "The regional manager";
  return (
    <div className="rmi-rowbox" data-asks>
      <button
        ref={ref}
        type="button"
        className="rmi-row"
        aria-label={`${name} asks you, on no issue: ${decision.question}`}
        aria-description={started?.inChat === true ? "Opens its chat, with the question's card" : "Opens its thread"}
        onClick={() => {
          if (started === null) return;
          navigate.toThread(started.threadId);
          // why not waited for: the card comes into the chat as the plugin shows it; a failure leaves the question here, where a press tries again.
          if (started.inChat) void show.mutate({ coordinatorId, decisionId: decision.id }).catch(() => {});
        }}
      >
        <span className="rmi-slot">{profile !== null && <AvatarBlob avatar={profile.avatar} size="xs" />}</span>
        <span className="rmi-unfiled-question">{decision.question}</span>
      </button>
    </div>
  );
}
