import "./page-tab.css";
import { Markdown, type ExperimentalThreadTabProps, type JsonValue } from "@get-bb/plugin-sdk/app";
import { useIsManagerThread } from "../../profile/use-manager.ts";
import { TabPage } from "../../ui/tab-page.tsx";
import { PAGE_TAB, pageDirective, pageTabParamsSchema } from "./open-page.ts";

export const pageTab = {
  ...PAGE_TAB,
  title: "Page",
  icon: "FileText",
  layout: "flush",
  component: PageTab,
  useVisible: useIsManagerThread,
} as const;

function PageTab({ params }: ExperimentalThreadTabProps & { params: JsonValue | null }) {
  const opened = pageTabParamsSchema.safeParse(params);
  return (
    <TabPage>
      {opened.success ? (
        <div className="rmi-page">
          <Markdown content={pageDirective(opened.data)} experimental_message={{ id: `page:${opened.data.file}`, threadId: opened.data.threadId, turnId: null, projectId: null }} />
        </div>
      ) : (
        <p className="px-2 text-sm text-muted-foreground">Open a page from Open in sidebar on it in the chat.</p>
      )}
    </TabPage>
  );
}
