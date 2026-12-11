import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginAgentConfiguration, PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import type { Store } from "./store.ts";
import { registerSubmitReviewTool } from "./submit-review-tool.ts";

const PLUGIN_ID = "pr-reviews";

// The tools bb would offer a review thread whose metadata is `pluginMetadata`.
function toolsFor(pluginMetadata: PluginAgentConfigurationContext["pluginMetadata"]): PluginAgentConfiguration["tools"] {
  let configure: ((ctx: PluginAgentConfigurationContext) => PluginAgentConfiguration) | undefined;
  const unused = () => assert.fail("offering the tool reads nothing else");
  registerSubmitReviewTool(
    {
      pluginId: PLUGIN_ID,
      agents: { registerTool: () => {}, configure: (provider) => void (configure = provider) },
      sdk: { threads: { defaultExecutionOptions: unused } },
      rpc: { experimental_invalidate: unused },
    },
    { runForThread: unused, snapshotFiles: unused, saveGuide: unused } satisfies Pick<Store, "runForThread" | "snapshotFiles" | "saveGuide">,
  );
  assert.ok(configure !== undefined);
  return configure({
    pluginMetadata,
    thread: { id: "thr_1", title: "Review #23", parentThreadId: null, sourceThreadId: null },
    project: { id: "proj_1", kind: "standard", name: "bb-plugins", gitRemoteUrl: null },
    environment: { id: "env_1", name: null, path: "/tmp/wt", branchName: null, workspaceProvisionType: null },
    host: { id: "host_1", name: "laptop" },
    provider: { id: "claude-code", model: "claude-opus-5-5", capabilities: { supportsNativeUserQuestion: true } },
    origin: { kind: null, pluginId: PLUGIN_ID },
  }).tools;
}

const HEAD = { number: 23, headSha: "aedf6ce0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6" };

test("a review thread on a GitHub repo or a GitLab project is offered submit_review", () => {
  assert.deepEqual(toolsFor({ repo: "owner/name", ...HEAD }), ["submit_review"]);
  assert.deepEqual(toolsFor({ repo: "gitlab:gitlab.example.com/group/sub/project", ...HEAD }), ["submit_review"]);
});

test("a review thread whose repo is neither shape is not", () => {
  assert.deepEqual(toolsFor({ repo: "gitlab:gitlab.example.com/project", ...HEAD }), []);
});
