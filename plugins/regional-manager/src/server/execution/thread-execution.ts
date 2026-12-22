import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Execution } from "../../model/agent/execution.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type ExecutionOptions = NonNullable<Awaited<ReturnType<Threads["defaultExecutionOptions"]>>>;

export type ThreadExecutionBb = {
  sdk: {
    threads: {
      list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<{ id: string; providerId: string }[]>;
      defaultExecutionOptions(args: { threadId: string }): Promise<Pick<ExecutionOptions, "model" | "reasoningLevel" | "serviceTier"> | null>;
    };
  };
};

export type Inherited = { execution: Execution; serviceTier: ExecutionOptions["serviceTier"] };

export async function inheritedFrom(bb: ThreadExecutionBb, threadId: string): Promise<Inherited | null> {
  const [[thread], options] = await Promise.all([bb.sdk.threads.list({ threadIds: [threadId], includeHidden: true, limit: 1 }), bb.sdk.threads.defaultExecutionOptions({ threadId })]);
  if (thread === undefined || options === null) return null;
  return { execution: { providerId: thread.providerId, model: options.model, reasoningLevel: options.reasoningLevel }, serviceTier: options.serviceTier };
}

export async function threadExecution(bb: ThreadExecutionBb, threadId: string): Promise<Execution | null> {
  return (await inheritedFrom(bb, threadId))?.execution ?? null;
}
