// A REST endpoint under GitLab's /api/v4, as glab api takes it: relative, built from typed parts,
// every part encoded. A project path is one segment, so `group/project` reads `group%2Fproject`;
// encoding also keeps glab's placeholders (`:id`, `:fullpath`) and a timestamp's colons out of it.
// Pure.

/** A path segment: a name, or an id or iid, which is an integer. */
export type Segment = string | number;

export function restEndpoint(segments: readonly Segment[], query: Readonly<Record<string, string | number>> = {}): string {
  const path = segments.map((segment) => encodeURIComponent(segmentText(segment))).join("/");
  const pairs = Object.entries(query).map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
  return pairs.length === 0 ? path : `${path}?${pairs.join("&")}`;
}

function segmentText(segment: Segment): string {
  if (typeof segment === "number" && !Number.isSafeInteger(segment)) throw new Error(`Not an id: ${segment}`);
  return String(segment);
}
