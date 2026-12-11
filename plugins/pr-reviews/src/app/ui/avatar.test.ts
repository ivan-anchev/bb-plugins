import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup } from "@testing-library/react";
import { repoSchema } from "../../forge/repo.ts";

// An author's avatar on each forge: GitHub's profile image, or GitLab's initials, which names no
// GitLab user to github.com.
const { Avatar } = await import("./avatar.tsx");

afterEach(cleanup);

test("a GitLab author shows their initials, with no image and nothing from github.com", () => {
  const view = renderSlot({ component: Avatar }, { login: "kakbemomche", repo: repoSchema.parse("gitlab:gitlab.com/group/app"), size: 16 });
  const markup = view.container.innerHTML;
  assert.equal(view.container.textContent, "KA");
  assert.equal(view.container.querySelector("img"), null);
  assert.doesNotMatch(markup, /github\.com/);
});

test("a GitHub author shows their GitHub profile image at 2x", () => {
  const view = renderSlot({ component: Avatar }, { login: "ivan-anchev", repo: repoSchema.parse("ivan-anchev/bb-plugins"), size: 16 });
  assert.equal(view.container.querySelector("img")?.getAttribute("src"), "https://github.com/ivan-anchev.png?size=32");
});
