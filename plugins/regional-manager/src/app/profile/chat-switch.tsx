// The Chat switch, in a started regional manager's profile editor. On: the user talks to the manager
// in a chat of its own, and its thread, with its history, stays behind the chat as its work thread.
// Off: one thread again. What it shows is the plugin's current read of the manager, never a copy
// kept from when the editor opened, and a change opens the thread the manager is talked to in now.
// A manager on a provider with no desk shows it disabled, saying why, as does one started in a chat
// whose work thread hasn't started yet.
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

// ------------------------------------------------------------------ layer 2

/** The manager once it is started, from the plugin's read: its thread, and whether that is its chat; null before then. `refetch` reads it again. */
function useStartedManager(coordinatorId: CoordinatorId) {
  const { read, manager } = useManagerRead(coordinatorId);
  return { manager: manager?.kind === "started" ? manager : null, refetch: () => void read.refetch() };
}

/**
 * Why the manager can't have a chat: its thread runs on a provider with no desk. null: it can, it has
 * one already (it can always turn it off), or bb hasn't listed its thread yet, when the server says why.
 */
function useNoDeskReason(manager: { threadId: string; inChat: boolean } | null): string | null {
  const { threads } = useSidebarThreads();
  const { providers } = useProviders();
  const providerId = manager === null || manager.inChat ? undefined : threads.find(({ id }) => id === manager.threadId)?.providerId;
  if (providerId === undefined || backingOf(providerId) !== null) return null;
  return noChatOn(providers.find(({ id }) => id === providerId)?.displayName ?? providerId);
}

/**
 * Saving the switch: what was asked while it saves (null: nothing saving); once it saves, the thread
 * the manager is talked to in now opens; a failure says why, and the manager is read again, so the
 * switch shows what is true after it.
 */
function useChatSave(coordinatorId: CoordinatorId, refetch: () => void) {
  const save = experimental_useRpcMutation({ contract, method: "setChat" });
  const navigate = useBbNavigate();
  // why kept: the failure names the way the user switched, which the read can't tell once it is read again.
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

/** What the switch's state means, or what it is doing while it saves. */
function hintOf(on: boolean, saving: boolean): string {
  if (saving) return on ? "Opening its chat…" : "Bringing back its own thread…";
  return on ? ON_MEANS : OFF_MEANS;
}
