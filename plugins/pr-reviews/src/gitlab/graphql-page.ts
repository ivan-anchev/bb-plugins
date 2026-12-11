// A page of a GitLab GraphQL connection, and how the pages after a read's first one are read: each
// from the cursor GitLab gave, by a constant document. glab.ts follows them to the last page. Pure.
import { z } from "zod";

/** A page's nodes, and the cursor of the next page; null on the last. */
export type Page<T> = { nodes: T[]; next: string | null };

/** A read's first page, and how each page after it is read: a constant document, whose answer `parse` reads. */
export type Paged<T> = { first: Page<T>; later: { query: string; parse(json: unknown): Page<T> } };

/** The fields a connection is read with: where its next page starts, then `fields` of each node. */
export const pageFields = (fields: string) => `{ pageInfo { hasNextPage endCursor } nodes { ${fields} } }`;

// why refuse more pages with no cursor: reading on would be impossible, and stopping would drop
// nodes without a word, so the answer is unreadable instead.
export const pageSchema = <T extends z.ZodType>(node: T) =>
  z
    .object({ pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }), nodes: z.array(node) })
    .refine(({ pageInfo }) => !pageInfo.hasNextPage || pageInfo.endCursor !== null, { message: "more pages follow, but no cursor says where", path: ["pageInfo", "endCursor"] })
    .transform(({ pageInfo, nodes }): Page<z.output<T>> => ({ nodes, next: pageInfo.hasNextPage ? pageInfo.endCursor : null }));
