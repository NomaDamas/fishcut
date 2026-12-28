// The contract of one Proof item (goal capcut-render, AC-1 .. AC-6). A check returns pass or fail with the numbers or
// the reason for the one report line; anything longer goes into `detail`, which the runner writes to ac-<n>.json.
export interface AcResult {
	readonly pass: boolean;
	/** `PASS AC-n <summary>`: the numbers. `FAIL AC-n <summary>`: the reason. One line. */
	readonly summary: string;
	readonly detail?: unknown;
}

/** Runs one command (an argument list, no shell) and says how it ended. Injected so tests never start a real tool. */
export type Runner = (
	command: readonly string[],
	options: {
		cwd: string;
		env?: Readonly<Record<string, string>>;
		timeoutMs?: number;
	},
) => Promise<{
	code: number;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	ms: number;
}>;

export interface AcContext {
	/** The repository (goal workspace) root. */
	readonly root: string;
	/** `.capcut-proof/<timestamp>/` of this run. */
	readonly runDir: string;
	readonly run: Runner;
	/** Dev-only: AC-6 does not execute `scripts/proof.sh` and so can never pass. */
	readonly skipProof: boolean;
	/** AC-2 only: also render the noise and control drafts (needs the throwaway daemon). */
	readonly calibrate?: boolean;
}

export type AcCheck = (context: AcContext) => Promise<AcResult>;

export interface AcEntry {
	readonly id: number;
	/** What the item proves, one phrase. */
	readonly title: string;
	readonly check: AcCheck;
}
