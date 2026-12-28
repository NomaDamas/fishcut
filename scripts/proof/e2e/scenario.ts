// A scenario is an ordered list of steps run against one page in one browser. A step is a function that throws
// when something is wrong (use node:assert or any throw) and returns one line saying what it verified.
//   - the first failed step stops the scenario; later steps are reported `not run`
//   - a console error, uncaught page error or HTTP >= 400 during a step fails that step (the first step also
//     owns what the page logged while it loaded), unless a step declared it expected (`expectErrors`): from that
//     moment to the end of the scenario, whenever it comes. A file the scenario took away (missingFileErrors) is
//     the usual case: the page may ask for it any time later (a preview drawn late on a loaded machine)
//   - every step leaves a screenshot, a failed step leaves the screen as it was when it failed
//   - report.json goes to the output folder; the caller turns report.status into the exit code
import { AssertionError } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserSession, openBrowser } from "./browser.ts";
import type { DaemonSession } from "./daemon.ts";

export interface StepContext extends BrowserSession {
	readonly dashboard: BrowserSession["page"];
	daemon: DaemonSession;
	/** Errors that are no step's failure from now on (see the file comment). */
	expectErrors(match: (error: string) => boolean): void;
}

/**
 * The errors of a page asking for a file the daemon does not have, at `path` (an asset's media address) or under it
 * (its peaks, its stems): the 404 answers and the console line Chromium writes for each.
 */
export function missingFileErrors(path: string): (error: string) => boolean {
	const under = (p: string) => p === path || p.startsWith(`${path}/`);
	return (error) => {
		const http = /^http 404: (\S+)$/.exec(error);
		if (http) return under(http[1] ?? "");
		const line =
			/^console: Failed to load resource: the server responded with a status of 404 \(Not Found\) at (\S+)$/.exec(
				error,
			);
		return line ? under(line[1] ?? "") : false;
	};
}

export interface ScenarioStep {
	id: string;
	run(ctx: StepContext): Promise<string>;
}

export interface StepResult {
	id: string;
	status: "passed" | "failed";
	detail: string;
	screenshot: string | null;
}

export interface ScenarioReport {
	schema: "fishcut-e2e";
	name: string;
	status: "pass" | "fail";
	startedAt: string;
	endedAt: string;
	chromium: string | null;
	url: string;
	setupError?: string;
	steps: StepResult[];
}

export interface ScenarioOptions {
	name: string;
	/** Address of the page to open before the first step. */
	url: string;
	steps: ScenarioStep[];
	daemon: DaemonSession;
	outDir: string;
	viewport?: { width: number; height: number };
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const show = (value: unknown) =>
	typeof value === "string"
		? JSON.stringify(value)
		: (JSON.stringify(value) ?? String(value));

/**
 * One line, because the Proof runner reports the last stdout line as the reason: node:assert's own message spans
 * several lines, so a failed `assert.equal` is rewritten as "expected X but got Y".
 */
export function messageOf(error: unknown): string {
	if (error instanceof AssertionError && error.generatedMessage)
		return `expected ${show(error.expected)} but got ${show(error.actual)} (${error.operator})`;
	return (error instanceof Error ? error.message : String(error))
		.replace(ANSI, "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.join(" | ");
}

export async function runScenario(
	options: ScenarioOptions,
): Promise<ScenarioReport> {
	if (options.steps.length === 0)
		throw new Error(`scenario ${options.name} has no steps`);
	const startedAt = new Date().toISOString();
	mkdirSync(options.outDir, { recursive: true });
	const steps: StepResult[] = [];
	let session: BrowserSession | undefined;
	let setupError: string | undefined;
	try {
		session = await openBrowser({
			outDir: options.outDir,
			viewport: options.viewport,
		});
		await session.page.goto(options.url);
		const expected: ((error: string) => boolean)[] = [];
		const capture = session.shot;
		const ctx: StepContext = {
			...session,
			dashboard: session.page,
			shot: (name) => capture(name, ctx.page),
			daemon: options.daemon,
			expectErrors: (match) => expected.push(match),
		};
		// errors the page logged while loading belong to the first step
		let seen = 0;
		for (const [index, step] of options.steps.entries()) {
			if (steps.some((s) => s.status === "failed")) {
				steps.push({
					id: step.id,
					status: "failed",
					detail: "not run: an earlier step failed",
					screenshot: null,
				});
				continue;
			}
			const file = `${String(index + 1).padStart(2, "0")}-${step.id}`;
			try {
				const detail = await step.run(ctx);
				const late = session.errors
					.slice(seen)
					.filter((e) => !expected.some((match) => match(e)));
				seen = session.errors.length;
				if (late.length)
					throw new Error(
						`browser errors during the step: ${late.join(" | ")}`,
					);
				steps.push({
					id: step.id,
					status: "passed",
					detail,
					screenshot: await ctx.shot(`${file}.png`),
				});
			} catch (error) {
				steps.push({
					id: step.id,
					status: "failed",
					detail: messageOf(error),
					screenshot: await ctx.shot(`${file}-failed.png`).catch(() => null),
				});
			}
		}
	} catch (error) {
		setupError = messageOf(error);
	}
	const chromiumVersion = session?.chromiumVersion ?? null;
	await session?.close();
	for (const step of options.steps.slice(steps.length)) {
		steps.push({
			id: step.id,
			status: "failed",
			detail: `not run: setup failed: ${setupError}`,
			screenshot: null,
		});
	}
	const report: ScenarioReport = {
		schema: "fishcut-e2e",
		name: options.name,
		status:
			!setupError &&
			steps.length === options.steps.length &&
			steps.every((s) => s.status === "passed")
				? "pass"
				: "fail",
		startedAt,
		endedAt: new Date().toISOString(),
		chromium: chromiumVersion,
		url: options.url,
		...(setupError ? { setupError } : {}),
		steps,
	};
	writeFileSync(
		join(options.outDir, "report.json"),
		`${JSON.stringify(report, null, 2)}\n`,
	);
	return report;
}

/** One line per step plus a summary line last (the Proof runner prints the last stdout line as the reason). */
export function reportLines(report: ScenarioReport, outDir: string): string[] {
	const lines = report.steps.map(
		(s) =>
			`${s.status === "passed" ? "PASS" : "FAIL"} ${report.name}/${s.id}: ${s.detail}`,
	);
	if (report.setupError)
		lines.push(`FAIL ${report.name}/setup: ${report.setupError}`);
	const failed = report.steps.filter((s) => s.status === "failed");
	const first = failed[0];
	lines.push(
		report.status === "pass"
			? `e2e ${report.name}: ${report.steps.length} steps pass (chromium ${report.chromium}), report ${join(outDir, "report.json")}`
			: `e2e ${report.name}: FAIL ${first ? `${first.id}: ${first.detail}` : "setup"} (${failed.length} of ${report.steps.length} steps; report ${join(outDir, "report.json")})`,
	);
	return lines;
}
