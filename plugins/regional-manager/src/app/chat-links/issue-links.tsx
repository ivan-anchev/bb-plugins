import "../board/issue/issue-board.css";
import "./chat-links.css";
import { createPortal } from "react-dom";
import type { IssueLink } from "../../model/issue/link/issue-link.ts";
import { IssueGlyph } from "../board/issue/status-glyph.tsx";
import { useBoardIssue } from "../board/use-board-issue.ts";
import { useDecoratedLinks } from "./links/decorated-links.ts";
import { LinkCard } from "./card/link-card.tsx";
import { useOpenOnClick } from "./open-on-click.ts";

export const issueLinks = { id: "issue-links", component: IssueLinks };

function IssueLinks() {
  const links = useDecoratedLinks();
  useOpenOnClick();
  return (
    <>
      {links.map(({ key, link, slot }) => createPortal(<LinkGlyph link={link} />, slot, String(key)))}
      <LinkCard links={links} />
    </>
  );
}

function LinkGlyph({ link }: { link: IssueLink }) {
  const { read, issue } = useBoardIssue(link.coordinatorId, link.issueId);
  return issue === undefined || read.error !== null ? null : (
    <>
      <IssueGlyph issue={issue} />{" "}
    </>
  );
}
