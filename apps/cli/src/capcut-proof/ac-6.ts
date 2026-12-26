import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AcCheck, AcContext } from "./types.ts";

// AC-6: the goal branch head passes ./fishcut check, scripts/check.sh, both canonical Python suites, the export
// render tests with FISHCUT_E2E_REQUIRE=1 and scripts/proof.sh.

export interface Ac6Step {
	readonly name: string;
	readonly command: readonly string[];
	/** Seconds the step may run before it counts as failed. */
	readonly timeoutMs: number;
	readonly env?: Readonly<Record<string, string>>;
	/** Files the step needs; a missing one fails the step before it runs (bun test ignores a path that is not there). */
	readonly needs?: readonly string[];
	/** A bun test step: a skipped test fails it (bun test exits 0 with skips, FISHCUT_E2E_REQUIRE=1 or not). */
	readonly noSkips?: boolean;
}

const MINUTE = 60_000;

/**
 * The capcut-render goal never runs speech synthesis: proof runs with the fake speech providers (AC-3 and AC-7 default
 * to the real local TTS). ac-11.sh sets the provider module for its own daemon the same way.
 */
export const fakeSpeechEnv = (root: string): Record<string, string> => ({
	DEV_DEMO_TTS: "fake",
	FISHCUT_AC7_TTS: "fake",
	FISHCUT_PROVIDER_MODULES: join(
		root,
		"packages/core/providers/test/fake-speech.ts",
	),
});

/** The repository tools' canonical suite runner owns pytest dependencies and its cutoff date. */
export const TOOLS_PYTEST =
	". scripts/ffmpeg/env.sh && ./fishcut check --suites --only scripts/tools";

/** The harness suite is registered in the repository tools' canonical pytest runner. */
export const CAPCUT_PROOF_PYTEST =
	". scripts/ffmpeg/env.sh && ./fishcut check --suites --only scripts/capcut-proof";

/**
 * Export render tests that skip when Electron or the pinned ffmpeg is missing, unless FISHCUT_E2E_REQUIRE=1. No proof
 * AC runs them (they carry no `covers(...)` feature tag), so this step does. Add such a test here, one line.
 */
export const EXPORT_RENDER_TESTS: readonly string[] = [
	"apps/server/test/export-lut.test.ts",
	"apps/server/test/export-adjust-layer.test.ts",
	"apps/server/test/export-compound.test.ts",
	"apps/server/test/export-curves-wheels.test.ts",
	"apps/server/test/export-container-tag.test.ts",
	"apps/server/test/export-native-size.test.ts",
];

/** The skip count of bun test's summary (` 3 skip`), 0 when there is none. */
export function skippedTests(output: string): number {
	const all = [...output.matchAll(/^\s*(\d+) skip$/gm)];
	return Number(all.at(-1)?.[1] ?? 0);
}

export const AC6_STEPS: readonly Ac6Step[] = [
	{
		name: "fishcut-check",
		command: ["./fishcut", "check"],
		timeoutMs: 15 * MINUTE,
	},
	{
		name: "check",
		command: ["bash", "scripts/check.sh"],
		timeoutMs: 30 * MINUTE,
	},
	{
		name: "tools-pytest",
		command: ["bash", "-c", TOOLS_PYTEST],
		timeoutMs: 30 * MINUTE,
	},
	{
		name: "capcut-proof-pytest",
		command: ["bash", "-c", CAPCUT_PROOF_PYTEST],
		timeoutMs: 30 * MINUTE,
	},
	{
		name: "export-render-tests",
		command: ["bun", "test", ...EXPORT_RENDER_TESTS.map((f) => `./${f}`)],
		timeoutMs: 20 * MINUTE,
		env: { FISHCUT_E2E_REQUIRE: "1" },
		needs: EXPORT_RENDER_TESTS,
		noSkips: true,
	},
	{
		name: "proof",
		command: ["bash", "scripts/proof.sh"],
		timeoutMs: 180 * MINUTE,
	},
];

const tail = (text: string, lines = 12) =>
	text.trimEnd().split("\n").slice(-lines).join("\n");

export async function runAc6(
	context: AcContext,
	steps: readonly Ac6Step[] = AC6_STEPS,
): ReturnType<AcCheck> {
	const results: {
		name: string;
		status: "PASS" | "FAIL" | "SKIPPED";
		code?: number;
		seconds?: number;
		skipped?: number;
		tail?: string;
	}[] = [];
	for (const step of steps) {
		if (step.name === "proof" && context.skipProof) {
			results.push({ name: step.name, status: "SKIPPED" });
			continue;
		}
		const missing = (step.needs ?? []).filter(
			(f) => !existsSync(join(context.root, f)),
		);
		if (missing.length > 0) {
			results.push({
				name: step.name,
				status: "FAIL",
				tail: `missing ${missing.join(", ")}`,
			});
			continue;
		}
		const done = await context.run(step.command, {
			cwd: context.root,
			timeoutMs: step.timeoutMs,
			...(step.name === "proof"
				? { env: fakeSpeechEnv(context.root) }
				: step.env
					? { env: step.env }
					: {}),
		});
		const skipped = step.noSkips
			? skippedTests(`${done.stdout}\n${done.stderr}`)
			: 0;
		const ok = done.code === 0 && !done.timedOut && skipped === 0;
		results.push({
			name: step.name,
			status: ok ? "PASS" : "FAIL",
			code: done.timedOut ? -1 : done.code,
			seconds: Math.round(done.ms / 100) / 10,
			...(step.noSkips ? { skipped } : {}),
			...(ok
				? {}
				: {
						tail: `${skipped > 0 ? `${skipped} skipped\n` : ""}${tail(done.stderr || done.stdout)}`,
					}),
		});
	}
	const line = `${results
		.map((r) => `${r.name} ${r.status.toLowerCase()}`)
		.join(", ")}, speech=fake`;
	const failed = results.filter((r) => r.status === "FAIL");
	const skipped = results.filter((r) => r.status === "SKIPPED");
	if (failed.length > 0)
		return {
			pass: false,
			summary: `failed ${failed.map((r) => r.name).join(", ")} (${line})`,
			detail: results,
		};
	if (skipped.length > 0)
		return {
			pass: false,
			summary: `proof skipped by --skip-proof (dev only, never a pass) (${line})`,
			detail: results,
		};
	return { pass: true, summary: line, detail: results };
}

export const ac6: AcCheck = (context) => runAc6(context);
