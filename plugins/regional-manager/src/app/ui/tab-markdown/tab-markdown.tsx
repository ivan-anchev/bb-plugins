import "./tab-markdown.css";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { inertHtml } from "./markdown-source.ts";

export function TabMarkdown({ text }: { text: string }) {
  const content = useMemo(() => inertHtml(text), [text]);
  return <Markdown content={content} className="rmi-markdown" />;
}
