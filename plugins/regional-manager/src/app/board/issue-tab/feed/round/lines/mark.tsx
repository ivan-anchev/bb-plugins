import type { Effect } from "../../../../../../model/feed/round.ts";
import type { Severity } from "../../../../../../model/verdict/review.ts";

export function Mark({ severity, effect }: { severity: Severity; effect: Effect | null }) {
  return <span className="rmi-mark" data-severity={severity} data-effect={effect ?? undefined} role="img" aria-label={`${severity}: ${effectText(effect)}`} />;
}

function effectText(effect: Effect | null): string {
  switch (effect) {
    case null:
      return "not triaged yet";
    case "blocks":
      return "blocks the work";
    case "follow-up":
      return "goes to the follow-up";
    case "nit":
      return "held as a nit";
    case "rejected":
      return "rejected";
    default:
      effect satisfies never;
      return "triaged";
  }
}
