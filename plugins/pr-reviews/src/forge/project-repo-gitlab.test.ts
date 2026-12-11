import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as hostCommand from "./host-command.ts";

// A fake glab: `auth status` answers each host as glab 1.138 does, recorded from its real output.
// A failure is Node's ExecFileException: exit 1 with glab's JSON still on stdout, or ENOENT.
const glabRuns: string[][] = [];
const failed = (fields: object) => Object.assign(new Error("Command failed"), fields);
const AUTH_STATUS: Record<string, () => string> = {
  "gitlab.example.com": () => JSON.stringify({ hosts: [{ host: "gitlab.example.com", state: "success", user: "reviewer", api_protocol: "https" }] }),
  "signed-out.example.com": () => {
    const said = "x signed-out.example.com has not been authenticated with glab; run `glab auth login --hostname signed-out.example.com` to authenticate";
    throw failed({ code: 1, stdout: JSON.stringify({ error: { message: said } }), stderr: `ERROR\n  ${said}.\n` });
  },
  "no-glab.example.com": () => {
    throw failed({ code: "ENOENT" });
  },
  "broken.example.com": () => {
    const error = "GET https://broken.example.com/api/v4/user: 401 {message: 401 Unauthorized}";
    throw failed({ code: 1, stdout: JSON.stringify({ hosts: [{ host: "broken.example.com", state: "error", error }] }), stderr: "" });
  },
};
mock.module("./host-command.ts", {
  namedExports: {
    ...hostCommand,
    runHostCommand: async (command: string, args: string[]) => {
      assert.equal(command, "glab", "only glab runs here: every project has a recorded remote");
      glabRuns.push(args);
      const host = args[args.indexOf("--hostname") + 1] ?? "";
      const answer = AUTH_STATUS[host];
      if (answer === undefined) assert.fail(`no fake answer for ${host}`);
      return answer();
    },
  },
});
const { projectRepo } = await import("./project-repo.ts");

const resolve = (gitRemoteUrl: string) => projectRepo({ gitRemoteUrl, sources: [] });
const runsDuring = async (read: () => Promise<unknown>) => {
  const before = glabRuns.length;
  await read();
  return glabRuns.slice(before);
};

test("an ssh remote on a custom port, on a host glab is signed in to, is a GitLab project; glab is asked once", async () => {
  const runs = await runsDuring(async () => {
    assert.deepEqual(await resolve("ssh://git@gitlab.example.com:8022/frontend/app.git"), { kind: "gitlab", repo: "gitlab:gitlab.example.com/frontend/app" });
  });
  assert.deepEqual(runs, [["auth", "status", "--hostname", "gitlab.example.com", "--output", "json"]]);

  const again = await runsDuring(async () => {
    assert.deepEqual(await resolve("git@gitlab.example.com:frontend/app.git"), { kind: "gitlab", repo: "gitlab:gitlab.example.com/frontend/app" });
  });
  assert.deepEqual(again, []);
});

test("a host glab has no sign-in for, or no glab at all, has no project, quietly", async () => {
  assert.deepEqual(await resolve("ssh://git@signed-out.example.com:8022/frontend/app.git"), { kind: "none" });
  assert.deepEqual(await resolve("git@no-glab.example.com:frontend/app.git"), { kind: "none" });
});

test("a sign-in glab's check failed is unreadable, with glab's line", async () => {
  assert.deepEqual(await resolve("git@broken.example.com:frontend/app.git"), {
    kind: "unreadable",
    message: "glab couldn't check its sign-in to broken.example.com: GET https://broken.example.com/api/v4/user: 401 {message: 401 Unauthorized}",
  });
});

test("github.com, and an https remote that names a port, never run glab", async () => {
  const runs = await runsDuring(async () => {
    assert.deepEqual(await resolve("git@github.com:ivan-anchev/bb-plugins.git"), { kind: "github", repo: "ivan-anchev/bb-plugins" });
    assert.deepEqual(await resolve("https://github.com/ivan-anchev"), { kind: "none" });
    assert.deepEqual(await resolve("https://gitlab.example.com:8443/a/b.git"), { kind: "none" });
  });
  assert.deepEqual(runs, []);
});
