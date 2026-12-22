import { attachmentIdSchema } from "../../model/attachment.ts";
import { coordinatorIdSchema } from "../../model/role.ts";
import type { Store } from "../store/store.ts";

type RouteRequest = { req: { query(name: string): string | undefined } };

export function attachmentRoute(store: Pick<Store, "attachmentFile">) {
  return (c: RouteRequest): Response => {
    const manager = coordinatorIdSchema.safeParse(c.req.query("manager"));
    const id = attachmentIdSchema.safeParse(c.req.query("id"));
    if (!manager.success || !id.success) return notFound();
    const file = store.attachmentFile(manager.data, id.data);
    if (file === null) return notFound();
    return new Response(file.bytes, {
      headers: {
        "content-type": file.type,
        "content-length": String(file.bytes.byteLength),
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  };
}

const notFound = () => new Response("Not found", { status: 404 });
