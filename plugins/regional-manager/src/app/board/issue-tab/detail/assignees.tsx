import { experimental_ProviderIcon as ProviderIcon, experimental_useSidebarThreads as useSidebarThreads, useBbNavigate, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useRef } from "react";
import type { IssueFeed } from "../../../../contract.ts";
import type { HoverCards } from "../../issue/hover-card/use-hover-card.ts";
import { useRing } from "../../../ui/motion/ring.ts";
import { useProviderOf, type Provider } from "../../../ui/provider/provider-of.ts";
import { Tipped } from "./property-tip.tsx";

type Assignee = IssueFeed["agents"][number];

export function Assignees({ agents, tips }: { agents: readonly Assignee[]; tips: HoverCards }) {
  const underWay = useUnderWayThreads();
  const providerOf = useProviderOf();
  return holderFirst(agents).map((agent) => {
    const provider = providerOf(agent.providerId);
    return (
      <Tipped key={agent.id} tips={tips} tipKey={`assignee:${agent.id}`} name={agent.ended === null ? "Assignee" : "Earlier assignee"} text={`${agent.id} · ${providerName(provider)}`}>
        <AssigneeChip agent={agent} provider={provider} working={agent.threadId !== null && underWay.has(agent.threadId)} />
      </Tipped>
    );
  });
}

const providerName = (provider: Provider): string => provider.name ?? provider.icon.id;

function AssigneeChip({ agent, provider, working }: { agent: Assignee; provider: Provider; working: boolean }) {
  const navigate = useBbNavigate();
  const spoken = `${agent.id}, ${providerName(provider)}, ${working ? "working" : "not working"}`;
  const look = { className: "rmi-assignee", "data-earlier": agent.ended !== null || undefined };
  const face = (
    <>
      {working && <WorkingRing />}
      <span className="rmi-assignee-mark">
        <ProviderIcon providerKind="agent" provider={provider.icon} aria-hidden />
      </span>
      <span className="rmi-assignee-id">{agent.id}</span>
    </>
  );
  const { threadId } = agent;
  if (threadId === null) {
    return (
      <span {...look} role="img" aria-label={spoken} tabIndex={0}>
        {face}
      </span>
    );
  }
  return (
    <button type="button" {...look} aria-label={`${spoken}. Open its thread`} onClick={() => navigate.toThread(threadId)}>
      {face}
    </button>
  );
}

function WorkingRing() {
  const ref = useRef<HTMLCanvasElement>(null);
  useRing(ref, RING_SIZE);
  return <canvas ref={ref} className="rmi-assignee-ring" style={{ width: RING_SIZE, height: RING_SIZE }} aria-hidden />;
}

const RING_SIZE = 12;

function useUnderWayThreads(): ReadonlySet<string> {
  const { threads } = useSidebarThreads();
  return new Set(threads.filter(({ status }) => isUnderWay(status)).map(({ id }) => id));
}

function isUnderWay(status: PluginSidebarThread["status"]): boolean {
  switch (status) {
    case "starting":
    case "active":
    case "stopping":
      return true;
    case "idle":
    case "pending":
    case "error":
      return false;
    default:
      status satisfies never;
      return false;
  }
}

function holderFirst(agents: readonly Assignee[]): Assignee[] {
  const endOf = ({ ended }: Assignee) => (ended === null ? Number.POSITIVE_INFINITY : ended.at);
  return [...agents].sort((a, b) => (endOf(a) === endOf(b) ? 0 : endOf(b) > endOf(a) ? 1 : -1));
}
