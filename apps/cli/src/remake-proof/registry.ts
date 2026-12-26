import { AC6_STEPS, runAc6 } from "../capcut-proof/ac-6.ts";
import type { AcEntry } from "../capcut-proof/types.ts";
import { ac1, ac2, ac3, ac4 } from "./checks.ts";
import type { RemakeSettings } from "./context.ts";

/** Tests of this harness, added to AC-6 beside the capcut-render steps (their lines are the goal's "existing checks"). */
export const REMAKE_PROOF_TESTS = {
	name: "remake-proof-tests",
	command: ["bun", "test", "apps/cli/test/remake-proof.test.ts"],
	timeoutMs: 10 * 60_000,
} as const;

/** Proof items of the remake goal. AC-5 is the user's side-by-side verdict and has no automated line. */
export function remakeRegistry(s: RemakeSettings): readonly AcEntry[] {
	return [
		{ id: 1, title: "draft structure and re-import", check: ac1(s) },
		{ id: 2, title: "BGM and sound effects placed", check: ac2(s) },
		{ id: 3, title: "text 조각 match the captions", check: ac3(s) },
		{ id: 4, title: "no placeholder clips", check: ac4(s) },
		{
			id: 6,
			title: "existing checks",
			check: (ctx) => runAc6(ctx, [...AC6_STEPS, REMAKE_PROOF_TESTS]),
		},
	];
}
