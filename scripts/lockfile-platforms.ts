// Fail when a platform-specific package's os, cpu or libc in package-lock.json
// differs from what the registry publishes for it (CI).
//   npm run lockfile:platforms
import { lockfilePlatformProblems, readPublishedFromRegistry } from "./lib/lockfile-platforms.ts";
import { exitWithProblems } from "./lib/cli.ts";
import { readJson } from "./lib/repo.ts";

const problems = await lockfilePlatformProblems(readJson("package-lock.json"), readPublishedFromRegistry);
exitWithProblems(problems);
console.log("✓ package-lock.json's platform fields match the registry");
