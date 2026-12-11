// navPanel component: the chosen PR's page, its header above the Summary, Changes and Guide tabs.
// The Guide tab shows one screen per review state.
import { useCallback, useRef, useState, type RefObject } from "react";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import type { ReviewThread } from "../../comments/thread-schema.ts";
import { reviewThreadOf, type PrDetail, type ReviewState } from "../../contract.ts";
import type { Repo } from "../../forge/repo.ts";
import { wordsFor } from "../../forge/words.ts";
import type { ForgeName } from "../../forge/repo.ts";
import { ForgeWordsProvider, pageWordsOf } from "../forge-words.tsx";
import { ChangesTab } from "../changes/changes-tab.tsx";
import type { ThreadReveal } from "../changes/thread-reveal.ts";
import { usePullRequest, useRecordVisit, type PrTarget } from "../queries.ts";
import { GuideView } from "../guide/guide-view.tsx";
import { GuideViewOptions, useViewOptions, type ViewOptionsState } from "../guide/view-options.tsx";
import { parseRoute } from "../routes.ts";
import { Button } from "../ui/button.tsx";
import { Notice } from "../ui/notice.tsx";
import { ReadError } from "../ui/read-error.tsx";
import { PrHeader } from "./pr-header.tsx";
import { PrTabs, type PrTab, type TabContent } from "./pr-tabs.tsx";
import { NoGuideScreen, NoneScreen, RunningScreen } from "./review-screens.tsx";
import { StaleBanner } from "./stale-banner.tsx";
import { SummaryTab } from "./summary-tab.tsx";

export function PrPage({ subPath }: PluginNavPanelProps) {
  const route = parseRoute(subPath);
  if (route.kind !== "pr") return <Notice>Choose a pull request.</Notice>;
  // Keyed: a different PR is a different page.
  return <PullRequestPage key={`${route.projectId}/${route.number}`} projectId={route.projectId} number={route.number} forge={route.forge} />;
}

/** `forge`: the one the link named, if it did. */
function PullRequestPage({ projectId, number, forge }: { projectId: string; number: number; forge: ForgeName | null }) {
  const pull = usePullRequest(projectId, number);
  // Until the PR is read, or when its read fails, only the link may name the forge; a link that
  // doesn't gets words that name none.
  const words = pageWordsOf(pull.data?.repo, forge);
  const thisPr = words === null ? "this page" : `this ${words.item}`;
  const visit = useRecordVisit({ projectId, number });
  const viewOptions = useViewOptions();
  const page = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // Focus a leaving notice held goes to the PR's title, or to the page before the PR loads. When
  // the whole page leaves, its ref is already detached, and focus is the next page's to place.
  const focusPage = useCallback(() => (title.current ?? page.current)?.focus(), []);
  return (
    <div ref={page} tabIndex={-1} className="flex h-full min-h-0 flex-col bg-background text-foreground outline-none">
      <ReadError read={pull} what={thisPr} />
      <VisitError visit={visit} thisPr={thisPr} onLeaveWithFocus={focusPage} />
      {pull.isLoading && <Notice>{words === null ? "Loading…" : `Loading ${words.item}…`}</Notice>}
      {pull.data !== undefined && <ReviewPage target={{ projectId, number }} repo={pull.data.repo} pr={pull.data.pr} review={pull.data.review} viewOptions={viewOptions} title={title} />}
    </div>
  );
}

// Without the visit, the sidebar's new-activity dot and the rail badge's project stay as they
// were: say so beside the page, with a way to record it again. The notice stays through a retry,
// its Try again focusable but inert (aria-disabled), so a retry that fails keeps the reader's place.
// `thisPr`: how the page names its PR, "this pull request".
function VisitError({ visit, thisPr, onLeaveWithFocus }: { visit: ReturnType<typeof useRecordVisit>; thisPr: string; onLeaveWithFocus(): void }) {
  // why a ref callback: React detaches it before it removes the notice, so its cleanup still sees
  // whether the notice holds focus, which would otherwise drop to the page body (REVIEW.md).
  const notice = useCallback(
    (region: HTMLElement | null) => {
      if (region === null) return;
      return () => {
        if (region.contains(document.activeElement)) onLeaveWithFocus();
      };
    },
    [onLeaveWithFocus],
  );
  return visit.error === null ? null : (
    <div ref={notice}>
      <Notice tone="error">
        Could not record that you opened {thisPr}: {visit.error.message}{" "}
        <Button variant="outline" size="sm" aria-disabled={visit.isPending} onClick={visit.isPending ? undefined : visit.retry}>
          Try again
        </Button>
      </Notice>
    </div>
  );
}

type ReviewPageProps = { target: PrTarget; repo: Repo; pr: PrDetail; review: ReviewState; viewOptions: ViewOptionsState; title: RefObject<HTMLHeadingElement | null> };

// One header and one tab bar for every review state, so their buttons keep keyboard focus while the
// state changes. A PR opens on Summary: the page is keyed by PR, so the tab is too. A review
// thread's row in the Summary tab's activity opens the Changes tab at that thread.
function ReviewPage({ target, repo, pr, review, viewOptions, title }: ReviewPageProps) {
  const [tab, setTab] = useState<PrTab>("summary");
  const [reveal, setReveal] = useState<ThreadReveal | null>(null);
  const asks = useRef(0);
  const showThread = (thread: ReviewThread) => {
    asks.current += 1;
    setReveal({ path: thread.path, threadId: thread.id, asked: asks.current });
    setTab("changes");
  };
  const onRevealed = useCallback(() => setReveal(null), []);
  return (
    <ForgeWordsProvider value={wordsFor(repo)}>
      <PrHeader target={target} repo={repo} pr={pr} hasReviewThread={reviewThreadOf(review) !== null} title={title} />
      <PrTabs
        selected={tab}
        onSelect={setTab}
        tabs={{
          summary: { status: { kind: "none" }, panel: <SummaryTab target={target} repo={repo} pr={pr} onShowThread={showThread} />, barEnd: null },
          changes: {
            status: { kind: "lines", added: pr.additions, removed: pr.deletions },
            panel: <ChangesTab target={target} shown={tab === "changes"} reveal={reveal} onRevealed={onRevealed} />,
            barEnd: null,
          },
          guide: guideTabOf(target, pr, review, viewOptions, tab === "guide"),
        }}
      />
    </ForgeWordsProvider>
  );
}

/** The Guide tab for a review state: its screen, its status, and the view options once there is a guide. */
function guideTabOf(target: PrTarget, pr: PrDetail, review: ReviewState, viewOptions: ViewOptionsState, shown: boolean): TabContent {
  switch (review.kind) {
    case "none":
      return { status: { kind: "none" }, panel: <NoneScreen target={target} />, barEnd: null };
    case "running":
      return { status: { kind: "writing" }, panel: <RunningScreen target={target} review={review} />, barEnd: null };
    case "no-guide":
      return { status: { kind: "none" }, panel: <NoGuideScreen target={target} review={review} />, barEnd: null };
    // A stale guide is still worth reading: it shows under a banner offering Update guide.
    case "ready":
    case "stale": {
      const head = { ...target, headSha: review.guideHeadSha };
      return {
        status: { kind: "ready" },
        panel: (
          <>
            {review.kind === "stale" && <StaleBanner target={target} pr={pr} guideHeadSha={review.guideHeadSha} />}
            {/* Keyed: a new guide is a new view. */}
            <GuideView key={review.guideHeadSha} head={head} viewOptions={viewOptions} shown={shown} />
          </>
        ),
        barEnd: <GuideViewOptions head={head} viewOptions={viewOptions} />,
      };
    }
    default:
      return review satisfies never;
  }
}
