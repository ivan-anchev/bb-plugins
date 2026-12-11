import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { PrCard } from "./src/app/home/pr-card.tsx";
import { PrPanel } from "./src/app/pr-panel.tsx";
import { RefreshButton } from "./src/app/page/refresh-button.tsx";
import { useReadyGuidesBadge } from "./src/app/ready-badge.ts";
import { reviewChatTab } from "./src/app/review-chat/review-chat-tab.tsx";
import { PANEL_ID, PANEL_PATH } from "./src/app/routes.ts";
import { GITLAB_LOGO, GitLabLogo } from "./src/app/ui/gitlab-logo.tsx";
import "./app.css";

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: GITLAB_LOGO, component: GitLabLogo });
  app.slots.navPanel({
    id: PANEL_ID,
    title: "PR Reviews",
    icon: "GitPullRequest",
    path: PANEL_PATH,
    component: PrPanel,
    experimental_useBadge: useReadyGuidesBadge,
    headerContent: RefreshButton,
  });
  app.slots.experimental_tab(reviewChatTab);
  // why: bb draws this title as an <h2> above the section; app.css hides it, the card has its own.
  app.slots.homepageSection({ id: "pull-requests", title: "Pull requests", component: PrCard });
});
