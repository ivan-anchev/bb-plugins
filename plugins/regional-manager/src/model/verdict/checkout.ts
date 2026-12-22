import { z } from "zod";

const MAX_LISTED = 20;

export const checkoutSchema = z.object({
  headSha: z.string().min(1),
  changedFiles: z.array(z.string()).max(MAX_LISTED),
  changedFileCount: z.number().int().min(0),
});
export type Checkout = z.infer<typeof checkoutSchema>;

export type CheckoutRead = { kind: "read"; branch: string | null; checkout: Checkout } | { kind: "unread"; reason: string };

export function checkoutOf(headSha: string, changedFiles: readonly { path: string; status: string }[], changedFileCount: number): Checkout {
  return { headSha, changedFiles: changedFiles.slice(0, MAX_LISTED).map(({ path, status }) => `${status} ${path}`), changedFileCount };
}

export function checkoutProblems(claimed: string, checkout: Checkout): string[] {
  const { headSha, changedFiles, changedFileCount } = checkout;
  const otherCommit = headSha === claimed ? [] : [`HEAD was ${headSha}, not the claimed ${claimed}`];
  if (changedFileCount === 0) return otherCommit;
  const more = changedFileCount - changedFiles.length;
  const listed = `${changedFiles.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
  return [...otherCommit, `the working tree had ${changedFileCount === 1 ? "1 changed file" : `${changedFileCount} changed files`}: ${listed}`];
}

export const NOT_CLEAN = "Not the claimed commit on a clean tree";

export const NOT_CLEAN_TREE = "Not a clean tree";

export function checkoutText(claimed: string, checkout: Checkout): string {
  const problems = checkoutProblems(claimed, checkout);
  const read = "bb's git plugin read the agent's environment as it handed off";
  return problems.length === 0 ? `${read}: the claimed commit ${claimed} checked out, on a clean working tree.` : `${read}: ${problems.join("; ")}.`;
}

export function worktreeText(checkout: Checkout): string {
  const problems = checkoutProblems(checkout.headSha, checkout);
  const read = "bb's git plugin read the verifier's worktree as it returned its verdict";
  return problems.length === 0 ? `${read}: commit ${checkout.headSha}, on a clean working tree.` : `${read}: ${problems.join("; ")}.`;
}
