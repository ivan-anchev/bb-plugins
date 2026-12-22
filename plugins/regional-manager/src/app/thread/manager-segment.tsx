import { experimental_THREAD_CONTEXT_SEGMENT_GROUPS as GROUPS, type ExperimentalThreadContextSegmentProps } from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo } from "react";
import type { Profile } from "../../model/profile/profile.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { ManagerAvatar } from "../profile/avatar/manager-avatar.tsx";
import { AVATAR_HOST } from "../profile/avatar/avatar-host.ts";
import { draftOf, profileEditKeyOf, storedDraftSchema, withLook } from "../profile/profile-draft.ts";
import { ProfileEditor } from "../profile/profile-editor.tsx";
import { useCoordinatorOfThread, useManager } from "../profile/use-manager.ts";
import { handFocusTo } from "../ui/focus-hand-off.ts";
import { useStored } from "../ui/stored.ts";

export const managerSegment = {
  id: "manager",
  title: "Regional manager",
  group: GROUPS.thread,
  summary: ManagerToggle,
  details: ManagerDetails,
  useVisible: ({ threadId }: { threadId: string }) => useCoordinatorOfThread(threadId).coordinator !== null,
};

const toggles = new Map<string, HTMLButtonElement>();

function ManagerToggle({ threadId, isExpanded, onToggle }: ExperimentalThreadContextSegmentProps) {
  const manager = useManagerOfThread(threadId);
  const toggleRef = useCallback(
    (button: HTMLButtonElement | null) => {
      if (button === null) return;
      toggles.set(threadId, button);
      return () => {
        if (toggles.get(threadId) === button) toggles.delete(threadId);
      };
    },
    [threadId],
  );
  return manager === null ? null : (
    <button
      {...AVATAR_HOST}
      ref={toggleRef}
      type="button"
      aria-expanded={isExpanded}
      aria-label={`${manager.profile.name}, edit profile`}
      onClick={onToggle}
      className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <ManagerAvatar avatar={manager.profile.avatar} size="xs" />
      <span className="truncate">{manager.profile.name}</span>
    </button>
  );
}

function ManagerDetails({ threadId, isExpanded, onToggle }: ExperimentalThreadContextSegmentProps) {
  const manager = useManagerOfThread(threadId);
  return !isExpanded || manager === null ? null : <Editor threadId={threadId} {...manager} onClose={onToggle} />;
}

type EditorProps = { threadId: string; coordinatorId: CoordinatorId; profile: Profile; onClose(): void };

function Editor({ threadId, coordinatorId, profile, onClose }: EditorProps) {
  const edit = useStored(localStorage, profileEditKeyOf(coordinatorId), storedDraftSchema);
  const takeFocus = useCallback(
    (name: HTMLElement | null) => {
      if (name !== null && document.activeElement === toggles.get(threadId)) name.focus();
    },
    [threadId],
  );
  const regionRef = useMemo(() => handFocusTo(() => toggles.get(threadId)), [threadId]);

  function close() {
    edit.store(null);
    onClose();
  }

  return (
    <div ref={regionRef} className="px-3 py-3">
      <ProfileEditor coordinatorId={coordinatorId} profile={profile} draft={edit.value === null ? draftOf(profile) : withLook(edit.value, profile.avatar)} onChange={edit.store} onClose={close} takeFocus={takeFocus} />
    </div>
  );
}

function useManagerOfThread(threadId: string): { coordinatorId: CoordinatorId; profile: Profile } | null {
  const { coordinator } = useCoordinatorOfThread(threadId);
  const profile = useManager(coordinator?.id ?? null)?.profile ?? null;
  return coordinator === null || profile === null ? null : { coordinatorId: coordinator.id, profile };
}
