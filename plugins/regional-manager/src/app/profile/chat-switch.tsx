import { experimental_useProviders as useProviders, experimental_useRpcMutation, experimental_useSidebarThreads as useSidebarThreads, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { coordinatorContract as contract } from "../../contract.ts";
import { backingOf, CHAT_STAYS, noChatOn } from "../../model/chat/desks.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { Switch } from "../ui/switch.tsx";
import { useManagerRead } from "./use-manager.ts";

const ON_MEANS = "You talk to it in its chat. Its own thread, with its history, opens from Work thread above the composer.";
const OFF_MEANS = "Talk to it in a chat of its own. This thread, with its history, stays behind the chat as its work thread.";

export function ChatSwitch({ coordinatorId }: { coordinatorId: CoordinatorId }) {
  const { manager, refetch } = useStartedManager(coordinatorId);
  const noDesk = useNoDeskReason(manager);
  const save = useChatSave(coordinatorId, refetch);
  if (manager === null) return null;
  const shown = save.asking ?? manager.inChat;
  const locked = manager.working ? noDesk : CHAT_STAYS;
  return (
    <div className="-mx-2 flex flex-col border-t border-border pt-2">
      <Switch checked={shown} onChange={save.change} disabled={save.asking !== null || locked !== null} label="Chat" hint={locked ?? hintOf(shown, save.asking !== null)} />
      {save.failure !== null && (
        <p role="alert" className="px-2 text-xs text-destructive-text text-pretty">
          {save.failure}
        </p>
      )}
    </div>
  );
}

function useStartedManager(coordinatorId: CoordinatorId) {
  const { read, manager } = useManagerRead(coordinatorId);
  return { manager: manager?.kind === "started" ? manager : null, refetch: () => void read.refetch() };
}

function useNoDeskReason(manager: { threadId: string; inChat: boolean } | null): string | null {
  const { threads } = useSidebarThreads();
  const { providers } = useProviders();
  const providerId = manager === null || manager.inChat ? undefined : threads.find(({ id }) => id === manager.threadId)?.providerId;
  if (providerId === undefined || backingOf(providerId) !== null) return null;
  return noChatOn(providers.find(({ id }) => id === providerId)?.displayName ?? providerId);
}

function useChatSave(coordinatorId: CoordinatorId, refetch: () => void) {
  const save = experimental_useRpcMutation({ contract, method: "setChat" });
  const navigate = useBbNavigate();
  const [asked, setAsked] = useState<boolean | null>(null);

  function change(on: boolean) {
    setAsked(on);
    save.mutate({ coordinatorId, on }).then(({ threadId }) => navigate.toThread(threadId), refetch);
  }

  return {
    asking: save.pendingInputs.at(-1)?.on ?? null,
    failure: save.error === null || asked === null ? null : `Could not turn the chat ${asked ? "on" : "off"}: ${save.error.message}`,
    change,
  };
}

function hintOf(on: boolean, saving: boolean): string {
  if (saving) return on ? "Opening its chat…" : "Bringing back its own thread…";
  return on ? ON_MEANS : OFF_MEANS;
}
