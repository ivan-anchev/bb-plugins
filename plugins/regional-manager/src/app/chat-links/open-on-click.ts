import { experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect } from "react";
import { coordinatorContract as contract } from "../../contract.ts";
import { useIssueLinkAt } from "./links/link-at.ts";
import { openIssueTabIn, threadOfPane } from "./panes.tsx";

export function useOpenOnClick(): void {
  const navigate = useBbNavigate();
  const linkAt = useIssueLinkAt();
  const coordinators = experimental_useRpcQuery({ contract, method: "coordinators", input: {} }).data?.coordinators;
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const found = linkAt(event.target);
      const managerThread = coordinators?.find(({ id }) => id === found?.link.coordinatorId)?.threadId;
      if (found === null || managerThread === undefined || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      openIssueTabIn(managerThread, found.link.issueId);
      if (threadOfPane(found.anchor) !== managerThread) navigate.toThread(managerThread, { split: true });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [coordinators, navigate, linkAt]);
}
