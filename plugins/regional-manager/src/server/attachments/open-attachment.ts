import type { PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { coordinatorContract } from "../../contract.ts";
import { opensInPanel } from "../../model/attachment.ts";
import type { Store } from "../store/store.ts";

type OpenAttachmentBb = {
  sdk: {
    threads: { storageLocation(args: { threadId: string }): Promise<{ hostId: string; storageRootPath: string }> };
    files: { write(args: { hostId: string; rootPath: string; path: string; content: string; contentEncoding: "base64"; createParents: true }): Promise<unknown> };
  };
};

export function attachmentHandlers(bb: OpenAttachmentBb, store: Pick<Store, "coordinator" | "attachmentFile">): PluginRpcHandlers<Pick<typeof coordinatorContract, "openAttachment">> {
  return {
    openAttachment: async ({ coordinatorId, id }) => {
      const coordinator = store.coordinator(coordinatorId);
      const file = coordinator === null ? null : store.attachmentFile(coordinatorId, id);
      if (coordinator === null || file === null) throw new Refusal({ code: "not_found", message: `There is no attachment ${id} of a started regional manager ${coordinatorId}.` });
      if (!opensInPanel(file)) throw new Refusal({ code: "invalid", message: `${file.name} downloads; only a Markdown attachment opens in the panel.` });
      const path = `attachments/${id}/${file.name}`;
      const { hostId, storageRootPath } = await bb.sdk.threads.storageLocation({ threadId: coordinator.workThreadId });
      await bb.sdk.files.write({ hostId, rootPath: storageRootPath, path: `${storageRootPath}/${path}`, content: Buffer.from(file.bytes).toString("base64"), contentEncoding: "base64", createParents: true });
      return { threadId: coordinator.workThreadId, path };
    },
  };
}
