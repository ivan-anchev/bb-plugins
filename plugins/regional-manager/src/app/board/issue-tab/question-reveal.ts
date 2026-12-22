import { useCallback, useSyncExternalStore } from "react";
import type { IssueId } from "../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../model/role.ts";

type Request = { coordinatorId: CoordinatorId; issueId: IssueId };

let waiting: Request | null = null;
const listeners = new Set<() => void>();

export const revealQuestionOf = (coordinatorId: CoordinatorId, issueId: IssueId): void => setWaiting({ coordinatorId, issueId });

export function useQuestionReveal(coordinatorId: CoordinatorId, issueId: IssueId): { asked: boolean; taken: () => void } {
  const request = useSyncExternalStore(subscribe, () => waiting);
  const asked = request !== null && request.coordinatorId === coordinatorId && request.issueId === issueId;
  const taken = useCallback(() => {
    if (waiting === request) setWaiting(null);
  }, [request]);
  return { asked, taken };
}

function setWaiting(next: Request | null): void {
  waiting = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
