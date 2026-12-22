// What the plugin says of a failure it caught: the error's own message, or the thrown value as text
// when something other than an Error was thrown.

/** The message of `error`, whatever was thrown. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
