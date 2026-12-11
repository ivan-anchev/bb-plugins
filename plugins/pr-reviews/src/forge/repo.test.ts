import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRepo, repoName, repoPath, repoSchema } from "./repo.ts";

const parts = (key: string) => parseRepo(repoSchema.parse(key));

test("a GitHub key is its owner and name", () => {
  assert.deepEqual(parts("owner/name"), { forge: "github", owner: "owner", name: "name" });
  assert.deepEqual(parts("get-bb/plugin.sdk"), { forge: "github", owner: "get-bb", name: "plugin.sdk" });
});

test("a GitLab key is its host and the project's whole path, subgroups included", () => {
  assert.deepEqual(parts("gitlab:gitlab.example.com/group/project"), { forge: "gitlab", host: "gitlab.example.com", path: "group/project" });
  assert.deepEqual(parts("gitlab:gitlab.example.com/a/b/c"), { forge: "gitlab", host: "gitlab.example.com", path: "a/b/c" });
});

test("a key of neither shape is refused", () => {
  for (const key of ["gitlab:host/project", "gitlab:/a/b", "gitlab:host/a/b/", "owner/name/extra", "gitlab:GitLab.example.com/a/b", "owner", ""]) {
    assert.equal(repoSchema.safeParse(key).success, false, key);
  }
});

test("a repo's own name is GitHub's name, or a GitLab project's last segment", () => {
  assert.equal(repoName(repoSchema.parse("owner/name")), "name");
  assert.equal(repoName(repoSchema.parse("gitlab:gitlab.example.com/a/b/c")), "c");
});

test("a repo reads as its forge writes it: GitHub's owner/name, or a GitLab project's path without its host", () => {
  assert.equal(repoPath(repoSchema.parse("Owner/Name")), "Owner/Name");
  assert.equal(repoPath(repoSchema.parse("gitlab:gitlab.example.com/a/b/c")), "a/b/c");
});
