import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { repoSchema } from "./repo.ts";

// Every command a forge runs goes through runHostCommand: here it only records the command.
const commands: string[] = [];
mock.module("../github/host-command.ts", {
  namedExports: {
    runHostCommand: async (command: string, args: string[]) => void commands.push([command, ...args].join(" ")),
    parseHostCommandFailure: () => assert.fail("no command fails here"),
    firstLine: () => assert.fail("no command fails here"),
  },
});
const { forgeFor, githubForge } = await import("./forge.ts");

test("a GitHub key is read through the GitHub adapter", () => {
  assert.equal(forgeFor(repoSchema.parse("ivan-anchev/bb-plugins")), githubForge);
});

test("a GitLab key is refused as not built yet, before any command runs", () => {
  assert.throws(
    () => forgeFor(repoSchema.parse("gitlab:gitlab.example.com/group/project")),
    (error) => error instanceof Refusal && error.code === "invalid" && error.message === "GitLab support is not built yet.",
  );
  assert.deepEqual(commands, []);
});
