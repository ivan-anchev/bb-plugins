import { z } from "zod";

export const kindSchema = z.enum(["build", "research"]);
export type Kind = z.infer<typeof kindSchema>;

export type Stage = "reviewing" | "verifying" | "in-review";

type Pipeline = {
  label: string;
  holds: readonly Kind[];
} & (
  | {
      delivers: "commit";
      stages: readonly Stage[];
    }
  | { delivers: "report"; stages: readonly [] }
);

export const PIPELINES: Record<Kind, Pipeline> = {
  build: { label: "Build", holds: ["build", "research"], delivers: "commit", stages: ["reviewing", "verifying", "in-review"] },
  research: { label: "Research", holds: ["research"], delivers: "report", stages: [] },
};

export function isVerified(kind: Kind): boolean {
  const stages: readonly Stage[] = PIPELINES[kind].stages;
  return stages.includes("verifying");
}

export const shipsCode = (kind: Kind): boolean => PIPELINES[kind].delivers === "commit";

export const minCriteria = (kind: Kind): number => (isVerified(kind) ? 1 : 0);
