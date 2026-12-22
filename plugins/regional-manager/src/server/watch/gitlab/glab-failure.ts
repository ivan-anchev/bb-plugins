import type { PrUnavailable } from "../../../model/verdict/pr.ts";
import { cliFailure, type CliWords, type HostCommandFailure } from "../host-command.ts";

export const glabWords = (host: string): CliWords => ({
  cli: "glab",
  forge: "gitlab",
  httpStatus: /(?:\(HTTP |^glab: HTTP )(\d{3})/m,
  notInstalled: `glab, the GitLab CLI, isn't installed on the machine running bb, so it can't read GitLab at ${host}`,
  signedOut: `glab isn't signed in to ${host} on the machine running bb: run glab auth login --hostname ${host} there`,
  rejected: `GitLab at ${host} rejected glab's credentials (HTTP 401): run glab auth login --hostname ${host} on the machine running bb`,
  unreachable: `couldn't reach GitLab at ${host}`,
  rateLimited: `GitLab at ${host} is limiting requests right now`,
  unexplained: (said) => `glab couldn't read GitLab at ${host}: ${said}`,
});

const SCHEMA_GAP = /doesn't exist on type/;

export function glabFailure(host: string, failure: HostCommandFailure): PrUnavailable {
  if (SCHEMA_GAP.test(failure.stderr)) return { kind: "persistent", forge: "gitlab", reason: `GitLab at ${host} lacks a field the plugin's query reads, so it is older than the plugin reads` };
  return cliFailure(glabWords(host), failure);
}
