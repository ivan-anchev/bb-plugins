// A merge request's state, changed as the reader: marked draft or ready by GitLab's GraphQL
// mutation, closed or reopened by its REST API. A merge request already in the state a change leads
// to is left as it is.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { StateChange } from "../../contract.ts";
import type { Repo } from "../../forge/repo.ts";
import { restEndpoint } from "../endpoint.ts";
import { gitlabProject, glabWrite, graphqlMutation } from "../glab-api.ts";
import { mrSegments } from "../merge-request.ts";

const SET_DRAFT = `mutation($projectPath: ID!, $iid: String!, $draft: Boolean!) {
  mergeRequestSetDraft(input: { projectPath: $projectPath, iid: $iid, draft: $draft }) { errors }
}`;

// A mutation GitLab refuses for the merge request answers with its reasons in `errors`, not as an error.
const setDraftSchema = z.object({ data: z.object({ mergeRequestSetDraft: z.object({ errors: z.array(z.string()) }) }) });

export async function changePrState(repo: Repo, number: number, change: StateChange): Promise<void> {
  const { host, path } = gitlabProject(repo);
  switch (change) {
    case "draft":
    case "ready": {
      const { errors } = await graphqlMutation(host, SET_DRAFT, { projectPath: path, iid: String(number), draft: change === "draft" }, (json) => setDraftSchema.parse(json).data.mergeRequestSetDraft);
      if (errors.length > 0) throw new Refusal({ code: "invalid", message: `GitLab refused it: ${errors.join(" ")}` });
      return;
    }
    case "close":
    case "reopen":
      await glabWrite(host, { method: "PUT", endpoint: restEndpoint(mrSegments(path, number)), body: { state_event: change } }, () => {});
      return;
    default:
      return change satisfies never;
  }
}
