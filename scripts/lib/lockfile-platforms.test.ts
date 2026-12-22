import assert from "node:assert/strict";
import { test } from "node:test";
import { lockfilePlatformProblems, type ReadPublished } from "./lockfile-platforms.ts";

type PlatformFields = Awaited<ReturnType<ReadPublished>>;

const MUSL = "@parcel/watcher-linux-x64-musl";
const MUSL_PATH = `node_modules/${MUSL}`;
const MUSL_PUBLISHED: PlatformFields = { os: ["linux"], cpu: ["x64"], libc: ["musl"] };

function registryEntry(name: string, version: string, fields: PlatformFields) {
  const file = name.split("/").at(-1);
  return { version, resolved: `https://registry.npmjs.org/${name}/-/${file}-${version}.tgz`, optional: true, ...fields };
}

function lockfile(packages: Record<string, unknown>) {
  return { name: "repo", lockfileVersion: 3, packages: { "": { name: "repo" }, ...packages } };
}

/** A registry that publishes `published` and records every package it was asked about. */
function fakeRegistry(published: Record<string, PlatformFields>) {
  const asked: string[] = [];
  const read: ReadPublished = async ({ name, version, resolved }) => {
    asked.push(`${name}@${version} via ${new URL(resolved).origin}`);
    const fields = published[`${name}@${version}`];
    if (!fields) throw new Error(`no ${name}@${version}`);
    return fields;
  };
  return { read, asked };
}

test("a lockfile whose platform fields match the registry has no problems", async () => {
  const registry = fakeRegistry({ [`${MUSL}@2.5.6`]: MUSL_PUBLISHED });
  const lock = lockfile({ [MUSL_PATH]: registryEntry(MUSL, "2.5.6", MUSL_PUBLISHED) });

  assert.deepEqual(await lockfilePlatformProblems(lock, registry.read), []);
  assert.deepEqual(registry.asked, [`${MUSL}@2.5.6 via https://registry.npmjs.org`]);
});

test("an entry that lost the libc its package publishes is a problem", async () => {
  const registry = fakeRegistry({ [`${MUSL}@2.5.6`]: MUSL_PUBLISHED });
  const lock = lockfile({ [MUSL_PATH]: registryEntry(MUSL, "2.5.6", { os: ["linux"], cpu: ["x64"] }) });

  assert.deepEqual(await lockfilePlatformProblems(lock, registry.read), [
    `${MUSL_PATH}: libc is missing in package-lock.json, but ${MUSL}@2.5.6 publishes ["musl"]`,
  ]);
});

test("an entry with a platform field its package doesn't publish, or a different value, is a problem", async () => {
  const esbuild = "@esbuild/linux-x64";
  const registry = fakeRegistry({ [`${esbuild}@0.27.0`]: { os: ["linux"], cpu: ["x64"] } });
  const lock = lockfile({
    [`node_modules/${esbuild}`]: registryEntry(esbuild, "0.27.0", { os: ["darwin"], cpu: ["x64"], libc: ["glibc"] }),
  });

  assert.deepEqual(await lockfilePlatformProblems(lock, registry.read), [
    `node_modules/${esbuild}: os is ["darwin"] in package-lock.json, but ${esbuild}@0.27.0 publishes ["linux"]`,
    `node_modules/${esbuild}: libc is ["glibc"] in package-lock.json, but ${esbuild}@0.27.0 publishes none`,
  ]);
});

test("a nested or aliased entry is checked as the package it installs", async () => {
  const registry = fakeRegistry({ [`${MUSL}@2.5.5`]: MUSL_PUBLISHED });
  const lock = lockfile({
    "plugins/notes/node_modules/watcher-musl": { name: MUSL, ...registryEntry(MUSL, "2.5.5", { os: ["linux"], cpu: ["x64"] }) },
  });

  assert.deepEqual(await lockfilePlatformProblems(lock, registry.read), [
    `plugins/notes/node_modules/watcher-musl: libc is missing in package-lock.json, but ${MUSL}@2.5.5 publishes ["musl"]`,
  ]);
});

test("entries without platform fields, workspace links and workspaces are not looked up", async () => {
  const registry = fakeRegistry({});
  const lock = lockfile({
    "node_modules/zod": registryEntry("zod", "4.3.0", {}),
    "node_modules/bb-plugin-notes": { resolved: "plugins/notes", link: true },
    "plugins/notes": { name: "bb-plugin-notes", version: "0.1.0", os: ["darwin"] },
  });

  assert.deepEqual(await lockfilePlatformProblems(lock, registry.read), []);
  assert.deepEqual(registry.asked, []);
});

test("a package the registry can't answer for fails the check instead of passing it", async () => {
  const lock = lockfile({ [MUSL_PATH]: registryEntry(MUSL, "2.5.6", MUSL_PUBLISHED) });

  await assert.rejects(lockfilePlatformProblems(lock, fakeRegistry({}).read), /no @parcel\/watcher-linux-x64-musl@2.5.6/);
});
