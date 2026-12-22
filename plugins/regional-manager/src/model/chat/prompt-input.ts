// A message as bb records it in a thread's request (client/turn/requested): its parts, each text,
// an image or a file. The chat reads one back from bb's events to send the user's message on again
// (server/chat/relay/forward.ts), so it is parsed here, to the SDK's own PromptInput shape (bb 0.52). Update
// it with the SDK: the compile-time check below fails when the shapes part.
import type { experimental_PluginServerBridgeTurnStartParams as TurnStart } from "@get-bb/plugin-sdk";
import { z } from "zod";

type PromptInput = TurnStart["input"][number];

/** A message's parts as bb takes them in a send: the user's message, as the chat holds one to send again. */
export type PromptInputs = TurnStart["input"];

const visibility = { visibility: z.literal("agent-only").optional() };

const resourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("thread"), label: z.string(), threadId: z.string(), projectId: z.string().optional() }),
  z.object({ kind: z.literal("project"), label: z.string(), projectId: z.string() }),
  z.object({ kind: z.literal("section"), label: z.string(), sectionId: z.string() }),
  z.object({ kind: z.literal("path"), label: z.string(), path: z.string(), entryKind: z.enum(["directory", "file"]), source: z.enum(["thread-storage", "workspace"]) }),
  z.object({
    kind: z.literal("command"),
    label: z.string(),
    name: z.string(),
    argumentHint: z.string().nullable(),
    origin: z.enum(["builtin", "project", "user"]),
    source: z.enum(["command", "skill"]),
    trigger: z.enum(["/", "$"]),
  }),
  z.object({ kind: z.literal("plugin"), label: z.string(), itemId: z.string(), pluginId: z.string(), icon: z.string().nullable().optional() }),
  z.object({ kind: z.literal("attachment"), label: z.string(), path: z.string() }),
]);

/** One part of a recorded message. */
const promptInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string(), mentions: z.array(z.object({ start: z.number(), end: z.number(), resource: resourceSchema })).default([]), ...visibility }),
  z.object({ type: z.literal("image"), url: z.string(), ...visibility }),
  z.object({ type: z.literal("localImage"), path: z.string(), hostId: z.string().optional(), sourceProjectId: z.string().optional(), ...visibility }),
  z.object({
    type: z.literal("localFile"),
    path: z.string(),
    hostId: z.string().optional(),
    mimeType: z.string().optional(),
    name: z.string().optional(),
    sizeBytes: z.number().optional(),
    sourceProjectId: z.string().optional(),
    ...visibility,
  }),
]) satisfies z.ZodType<PromptInput, unknown>;

/** A recorded message's parts, as bb takes them in a send. */
export const promptInputsSchema = z.array(promptInputSchema);
