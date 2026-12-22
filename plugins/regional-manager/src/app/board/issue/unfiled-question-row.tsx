import "./row/row-box.css";
import { experimental_useRpcMutation, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { Ref } from "react";
import { coordinatorContract as contract } from "../../../contract.ts";
import type { UnfiledQuestion } from "../../../model/board/board-groups.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { ManagerAvatar } from "../../profile/avatar/manager-avatar.tsx";
import { AVATAR_HOST } from "../../profile/avatar/avatar-host.ts";
import { useManager } from "../../profile/use-manager.ts";

type UnfiledQuestionRowProps = { ref: Ref<HTMLButtonElement>; coordinatorId: CoordinatorId; decision: UnfiledQuestion };

export function UnfiledQuestionRow({ ref, coordinatorId, decision }: UnfiledQuestionRowProps) {
  const navigate = useBbNavigate();
  const manager = useManager(coordinatorId);
  const show = experimental_useRpcMutation({ contract, method: "showQuestion" });
  const profile = manager?.profile ?? null;
  const started = manager?.kind === "started" ? manager : null;
  const name = profile?.name ?? "The regional manager";
  return (
    <div className="rmi-rowbox" data-asks>
      <button
        {...AVATAR_HOST}
        ref={ref}
        type="button"
        className="rmi-row"
        aria-label={`${name} asks you, on no issue: ${decision.question}`}
        aria-description={started?.inChat === true ? "Opens its chat, with the question's card" : "Opens its thread"}
        onClick={() => {
          if (started === null) return;
          navigate.toThread(started.threadId);
          if (started.inChat) void show.mutate({ coordinatorId, decisionId: decision.id }).catch(() => {});
        }}
      >
        <span className="rmi-slot">{profile !== null && <ManagerAvatar avatar={profile.avatar} size="xs" />}</span>
        <span className="rmi-unfiled-question">{decision.question}</span>
      </button>
    </div>
  );
}
