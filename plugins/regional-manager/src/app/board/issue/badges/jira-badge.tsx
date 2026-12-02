// The Jira ticket an issue was started from, as a badge beside its pull request's: the Jira mark and
// the key in the draft PR's muted ink on a 10% wash (badges.css `.rmi-jira`), a link that opens the
// ticket in a new tab, as the PR badge does. On a Board under 420 wide the row's keeps the mark
// alone; its name and tooltip still say the key. The plugin never calls Jira: this is only a link.
import "./badges.css";
import type { JiraTicket } from "../../../../model/issue/jira/jira-ticket.ts";

export function JiraBadge({ ticket }: { ticket: JiraTicket }) {
  const said = `Jira ${ticket.key}, opens in a new tab`;
  return (
    <a className="rmi-jira" href={ticket.url} target="_blank" rel="noreferrer" title={said} aria-label={said}>
      <JiraMark />
      <span className="rmi-jira-key">{ticket.key}</span>
    </a>
  );
}

// ------------------------------------------------------------------ layer 2

/** Simple Icons' Jira mark (CC0), monochrome in the badge's ink, at the PR glyph's 11. */
function JiraMark() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z" />
    </svg>
  );
}
