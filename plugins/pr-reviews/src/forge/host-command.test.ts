import assert from "node:assert/strict";
import { mock, test } from "node:test";

// The env each process gets, recorded where the runner hands it to bb.
const envs: Record<string, string | undefined>[] = [];
mock.module("@get-bb/plugin-sdk/process", {
  namedExports: {
    experimental_hostToolchain: { environment: (env: Record<string, string | undefined>) => ({ ...env }) },
    experimental_execHostFile: (_command: string, _args: string[], options: { env: Record<string, string | undefined> }) => {
      envs.push(options.env);
      return Object.assign(Promise.resolve({ stdout: "", stderr: "" }), { child: { stdin: null } });
    },
  },
});
const { parseHostCommandFailure, runHostCommand } = await import("./host-command.ts");

test("the command inherits our environment, with the quiet overrides on top", async () => {
  const pager = process.env.GH_PAGER;
  process.env.GH_PAGER = "less";
  try {
    await runHostCommand("gh", ["auth", "status"]);
    const env = envs.at(-1) ?? assert.fail("no command ran");
    assert.ok(process.env.HOME);
    assert.equal(env.HOME, process.env.HOME);
    assert.equal(env.GH_PAGER, "cat");
    assert.equal(env.GH_PROMPT_DISABLED, "1");
  } finally {
    if (pager === undefined) delete process.env.GH_PAGER;
    else process.env.GH_PAGER = pager;
  }
});

test("a failure carries the exit code and output; killed says whether the timeout stopped it", () => {
  assert.deepEqual(parseHostCommandFailure(Object.assign(new Error("Command failed"), { code: 1, stdout: "{}", stderr: "gh: Not Found (HTTP 404)\n" })), {
    code: 1,
    syscall: "",
    stdout: "{}",
    stderr: "gh: Not Found (HTTP 404)\n",
    killed: false,
  });
  assert.equal(parseHostCommandFailure(Object.assign(new Error("Command failed"), { code: null, killed: true, signal: "SIGTERM", stdout: "", stderr: "" })).killed, true);
  // A spawn error has no output at all, and names the call that failed.
  assert.deepEqual(parseHostCommandFailure(Object.assign(new Error("spawn E2BIG"), { code: "E2BIG", syscall: "spawn" })), { code: "E2BIG", syscall: "spawn", stdout: "", stderr: "", killed: false });
});
