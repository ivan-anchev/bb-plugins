// package-lock.json copies each platform-specific package's `os`, `cpu` and
// `libc` from its published manifest, and npm's install-time platform check
// reads them from the lockfile. An npm that doesn't know a field drops it on
// every lockfile write (npm 10 drops `libc`), and a later npm never adds it
// back to an existing entry, so only the registry can tell the lockfile is wrong.
import { z } from "zod";

const PLATFORM_FIELDS = ["os", "cpu", "libc"] as const;

const platformFieldsSchema = z.object({
  os: z.array(z.string()).optional(),
  cpu: z.array(z.string()).optional(),
  libc: z.array(z.string()).optional(),
});

export type PlatformFields = z.infer<typeof platformFieldsSchema>;

const lockEntrySchema = platformFieldsSchema.extend({
  name: z.string().optional(),
  version: z.string().optional(),
  resolved: z.string().optional(),
  link: z.boolean().optional(),
});

const lockfileSchema = z.object({ packages: z.record(z.string(), lockEntrySchema) });

type PlatformPackage = { path: string; name: string; version: string; resolved: string; fields: PlatformFields };

/** Reads one published package version's platform fields. */
export type ReadPublished = (pkg: { name: string; version: string; resolved: string }) => Promise<PlatformFields>;

/** One line per lockfile entry whose platform fields differ from what its package publishes. */
export async function lockfilePlatformProblems(lockfile: unknown, readPublished: ReadPublished): Promise<string[]> {
  const packages = platformPackages(lockfileSchema.parse(lockfile));
  const published = await Promise.all(packages.map(readPublished));
  return packages.flatMap((pkg, index) => fieldMismatches(pkg, published[index]!));
}

/** Reads the fields from the registry that served the package's tarball. */
export const readPublishedFromRegistry: ReadPublished = async ({ name, version, resolved }) => {
  const url = `${new URL(resolved).origin}/${name.replace("/", "%2f")}/${version}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return platformFieldsSchema.parse(await response.json());
};

function platformPackages(lockfile: z.infer<typeof lockfileSchema>): PlatformPackage[] {
  return Object.entries(lockfile.packages).flatMap(([path, entry]) => {
    const isInstalledPackage = path.includes("node_modules/") && !entry.link;
    const hasPlatformFields = PLATFORM_FIELDS.some((field) => entry[field] !== undefined);
    if (!isInstalledPackage || !hasPlatformFields) return [];
    if (!entry.version || !entry.resolved) throw new Error(`${path} has platform fields but no version or resolved URL`);
    const name = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    return [{ path, name, version: entry.version, resolved: entry.resolved, fields: entry }];
  });
}

function fieldMismatches(pkg: PlatformPackage, published: PlatformFields): string[] {
  return PLATFORM_FIELDS.filter((field) => JSON.stringify(pkg.fields[field]) !== JSON.stringify(published[field])).map(
    (field) =>
      `${pkg.path}: ${field} is ${JSON.stringify(pkg.fields[field]) ?? "missing"} in package-lock.json, ` +
      `but ${pkg.name}@${pkg.version} publishes ${JSON.stringify(published[field]) ?? "none"}`,
  );
}
