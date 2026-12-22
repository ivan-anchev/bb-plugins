import { z } from "zod";

export const issueKeySchema = z.string().regex(/^[A-Z]{1,3}$/, "An issue key is one to three capital letters").brand<"issueKey">();
export type IssueKey = z.infer<typeof issueKeySchema>;

const NO_LETTERS = "ISS";
const KEY_LENGTH = 3;

export function issueKeyOf(projectName: string): IssueKey {
  const words = wordsOf(projectName);
  const letters = words.length >= KEY_LENGTH ? words.map((word) => word.charAt(0)).join("") : words.join("");
  return issueKeySchema.parse((letters.slice(0, KEY_LENGTH) || NO_LETTERS).toUpperCase());
}

function wordsOf(name: string): string[] {
  return name
    .normalize("NFD")
    .split(/[\s\-_.]+|(?<=[a-z])(?=[A-Z])/)
    .map((word) => word.replace(/[^A-Za-z]/g, ""))
    .filter((word) => word !== "");
}
