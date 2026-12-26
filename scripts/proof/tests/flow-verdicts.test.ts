import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderPage } from "../capcut-flow/page.ts";
import {
	pngSize,
	pngSizeOf,
	solidPng,
	writeSolidPng,
} from "../capcut-flow/png.ts";
import {
	captureEnvironment,
	committedRuntimeSha,
	prepareCaptureRuntime,
	recordCaptureBuild,
} from "../capcut-flow/provenance.ts";
import {
	checkVerdicts,
	type Env,
	repoEnv,
	STAGE_LABELS,
	STAGES,
	type Step,
	type VerdictFile,
} from "../capcut-flow/verdicts.ts";
import { pickMainWindow, type WindowInfo } from "../capcut-flow/windows.ts";
import {
	cleanTemps,
	PROOF_DIR,
	REPO_ROOT,
	sh,
	tempDir,
	writeFiles,
} from "./helpers.ts";

afterAll(cleanTemps);

const SAMPLE_DIR = join(PROOF_DIR, "capcut-flow/sample");
const SAMPLE = join(SAMPLE_DIR, "verdicts.json");
const load = (name: string) =>
	JSON.parse(readFileSync(join(SAMPLE_DIR, name), "utf8")) as VerdictFile;

/** An environment that needs no git: one tracked doc, one known commit, one tested feature. */
function fakeEnv(base: string, stages: string[] = ["import"]): Env {
	return {
		repoRoot: REPO_ROOT,
		base,
		stages,
		features: new Set(["segment-split"]),
		hasCommit: (sha) => sha === "abcdef1",
		isAncestor: () => true,
		observations: { schema: 1, steps: [{ step: "sample-1", stage: "import" }] },
		isTracked: (path) => path === "scripts/proof/README.md",
	};
}

function sampleStep(): Step {
	return load("verdicts.json").steps[0] as Step;
}

function withStep(step: Partial<Step>): VerdictFile {
	return { schema: 1, steps: [{ ...sampleStep(), ...step } as Step] };
}

describe("AC-14 verdict checker", () => {
	test("the committed one-step sample passes on its stage", () => {
		const r = checkVerdicts(load("verdicts.json"), fakeEnv(SAMPLE_DIR));
		expect(r.problems).toEqual([]);
		expect(r.summary).toBe(
			"1 steps: same 0, fixed 0, exception 1, open 0 (stages checked: import)",
		);
	});

	test("the three committed broken samples fail, each for its own reason", () => {
		const env = fakeEnv(SAMPLE_DIR);
		expect(
			checkVerdicts(load("broken-missing-capture.json"), env).problems,
		).toEqual(["sample-1: fishcut_ref missing.png does not exist"]);
		expect(checkVerdicts(load("broken-open.json"), env).problems).toEqual([
			"sample-1: verdict is open",
		]);
		expect(
			checkVerdicts(load("broken-exception-no-doc.json"), env).problems,
		).toEqual([
			"sample-1: exception without doc (the screen's canonical doc that states the difference)",
		]);
	});

	// 0ec9b09d9 (#1129): each observed step requires a verdict, independent of stage, file order or the other observed steps.
	test("removing a verdict identifies that observation across all workflow stages", () => {
		const steps = STAGES.map((stage, i) => ({
			...sampleStep(),
			stage,
			step: `observation-${i}`,
		}));
		const env = {
			...fakeEnv(SAMPLE_DIR, [...STAGES]),
			observations: {
				schema: 1 as const,
				steps: steps.map(({ stage, step }) => ({ stage, step })).reverse(),
			},
		};
		for (let mask = 0; mask < 1 << steps.length; mask++) {
			const kept = steps.filter((_, i) => mask & (1 << i));
			const missing = steps.filter((_, i) => !(mask & (1 << i)));
			const report = checkVerdicts({ schema: 1, steps: kept }, env);
			expect(
				report.problems
					.filter((problem) =>
						problem.endsWith(": observed step has no verdict"),
					)
					.sort(),
				`mask ${mask}`,
			).toEqual(
				missing.map((s) => `${s.step}: observed step has no verdict`).sort(),
			);
			expect(report.ok).toBe(missing.length === 0);
		}
	});
	test("every stage of STAGES (six, advanced last) is required unless fewer are named", () => {
		expect(STAGES).toEqual([
			"import",
			"cut",
			"captions",
			"music",
			"export",
			"advanced",
		]);
		const r = checkVerdicts(
			load("verdicts.json"),
			fakeEnv(SAMPLE_DIR, [...STAGES]),
		);
		expect(r.problems).toEqual([
			"stage cut has no step",
			"stage captions has no step",
			"stage music has no step",
			"stage export has no step",
			"stage advanced has no step",
		]);
		expect(r.summary).not.toContain("stages checked");
	});

	test("an advanced step counts like the others: open is a problem, a decided one passes", () => {
		const advanced = (verdict: Partial<Step>): [VerdictFile, Env] => [
			withStep({ step: "advanced-1", stage: "advanced", ...verdict }),
			{
				...fakeEnv(SAMPLE_DIR, ["advanced"]),
				observations: {
					schema: 1,
					steps: [{ step: "advanced-1", stage: "advanced" }],
				},
			},
		];
		const open = checkVerdicts(...advanced({ verdict: "open" }));
		expect(open.problems).toEqual(["advanced-1: verdict is open"]);
		const decided = checkVerdicts(...advanced({}));
		expect(decided.problems).toEqual([]);
		expect(decided.summary).toBe(
			"1 steps: same 0, fixed 0, exception 1, open 0 (stages checked: advanced)",
		);
		// the full run (all six stages) does not drop it: an open advanced step fails it
		const [file] = advanced({ verdict: "open" });
		const full = checkVerdicts(file, fakeEnv(SAMPLE_DIR, [...STAGES]));
		expect(full.problems).toContain("advanced-1: verdict is open");
	});

	test("coverage rejects an omitted observation and an unrelated PR", () => {
		const env = fakeEnv(SAMPLE_DIR);
		env.observations.steps.push({ step: "import-2", stage: "import" });
		expect(checkVerdicts(withStep({ verdict: "same" }), env).ok).toBe(false);
		expect(
			checkVerdicts(
				withStep({
					verdict: "fixed",
					fixed_by: "https://github.com/unrelated/missing/pull/999999",
					feature: "segment-split",
				}),
				fakeEnv(SAMPLE_DIR),
			).ok,
		).toBe(false);
	});

	test("coverage rejects extra, duplicate observations and stage mismatch", () => {
		const env = fakeEnv(SAMPLE_DIR);
		expect(
			checkVerdicts(withStep({ step: "unknown" }), env).problems,
		).toContain("unknown: unknown observation");
		expect(checkVerdicts(withStep({ stage: "cut" }), env).problems).toContain(
			"sample-1: observation stage mismatch",
		);
		env.observations.steps.push({ step: "sample-1", stage: "import" });
		expect(checkVerdicts(withStep({}), env).problems).toContain(
			"sample-1: duplicate observation",
		);
	});
	test("fixed capture binds content and loaded build; missing, stale and altered evidence fails", () => {
		const dir = tempDir();
		const capture = join(dir, "fishcut.png");
		copyFileSync(join(SAMPLE_DIR, "fishcut.png"), capture);
		const sha = "a".repeat(40);
		const build = {
			git_sha: sha,
			source_stamp: "1".repeat(16),
			build_id: `${sha.slice(0, 12)}-${Date.parse("2020-01-01T00:00:00Z")}`,
			started_at: "2020-01-01T00:00:00Z",
		};
		const env = {
			...fakeEnv(dir),
			hasCommit: (s: string) => s === sha,
			isAncestor: (a: string, b: string) =>
				a === sha && (b === sha || b === "HEAD"),
		};
		const file = withStep({
			verdict: "fixed",
			fixed_by: sha,
			feature: "segment-split",
			capcut_ref: "fishcut.png",
		});
		expect(checkVerdicts(file, env).ok).toBe(false);
		recordCaptureBuild(capture, build, build, sha);
		expect(checkVerdicts(file, env).problems).toEqual([]);
		expect(() =>
			recordCaptureBuild(
				capture,
				build,
				{ ...build, build_id: "restart" },
				sha,
			),
		).toThrow();
		expect(() =>
			recordCaptureBuild(capture, build, build, "b".repeat(40)),
		).toThrow();
		expect(checkVerdicts(file, { ...env, isAncestor: () => false }).ok).toBe(
			false,
		);
		const manifest = JSON.parse(readFileSync(`${capture}.build.json`, "utf8"));
		writeFileSync(
			`${capture}.build.json`,
			JSON.stringify({
				...manifest,
				build: { ...build, git_sha: "b".repeat(40) },
				web_git_sha: "b".repeat(40),
			}),
		);
		expect(checkVerdicts(file, env).ok).toBe(false);
		recordCaptureBuild(capture, build, build, sha);
		writeSolidPng(capture, 800, 500, [11, 12, 13]);
		expect(checkVerdicts(file, env).ok).toBe(false);
	});

	test("malformed JSON values produce diagnostics, not TypeError", () => {
		for (const file of [
			null,
			{ schema: 1, steps: [null] },
			{
				schema: 1,
				steps: [
					{ ...sampleStep(), verdict: "fixed", fixed_by: 42, feature: {} },
				],
			},
			{ schema: 1, steps: [{ ...sampleStep(), doc: 42, reason: 3 }] },
		]) {
			expect(
				checkVerdicts(file as unknown as VerdictFile, fakeEnv(SAMPLE_DIR)).ok,
			).toBe(false);
		}
	});

	test("real git ancestry rejects old capture and unrelated commit; runtime guard rejects dirty sources", () => {
		const root = tempDir();
		const git = (...args: string[]) => {
			const r = Bun.spawnSync(
				[
					"git",
					"-c",
					"user.name=Proof",
					"-c",
					"user.email=proof@example.invalid",
					...args,
				],
				{ cwd: root },
			);
			if (r.exitCode !== 0) throw new Error(r.stderr.toString());
			return r.stdout.toString().trim();
		};
		git("init", "-q");
		writeFiles(join(root, "apps"), { "example.ts": "before" });
		git("add", "apps");
		git("commit", "-qm", "before");
		const before = git("rev-parse", "HEAD");
		writeFiles(join(root, "apps"), { "example.ts": "fixed" });
		git("add", "apps");
		git("commit", "-qm", "fixed");
		const fixed = git("rev-parse", "HEAD");
		const sibling = git(
			"commit-tree",
			"HEAD^{tree}",
			"-p",
			before,
			"-m",
			"unrelated",
		);
		expect(committedRuntimeSha(root)).toBe(fixed);
		const env = repoEnv(join(root, "verdicts.json"), ["import"], root);
		env.observations = {
			schema: 1,
			steps: [{ step: "sample-1", stage: "import" }],
		};
		copyFileSync(join(SAMPLE_DIR, "fishcut.png"), join(root, "fishcut.png"));
		const file = withStep({
			verdict: "fixed",
			fixed_by: fixed,
			feature: "segment-split",
			capcut_ref: "fishcut.png",
		});
		const record = (sha: string) => {
			const started_at = "2020-01-01T00:00:00Z";
			const b = {
				git_sha: sha,
				source_stamp: "1".repeat(16),
				build_id: `${sha.slice(0, 12)}-${Date.parse(started_at)}`,
				started_at,
			};
			recordCaptureBuild(join(root, "fishcut.png"), b, b, sha);
		};
		record(before);
		expect(checkVerdicts(file, env).ok).toBe(false);
		record(fixed);
		expect(checkVerdicts(file, env).problems).toEqual([]);
		expect(
			checkVerdicts(
				{ ...file, steps: [{ ...(file.steps[0] as Step), fixed_by: sibling }] },
				env,
			).ok,
		).toBe(false);
		record(sibling);
		expect(checkVerdicts(file, env).ok).toBe(false);
		writeFiles(join(root, "apps"), { "example.ts": "dirty" });
		expect(() => committedRuntimeSha(root)).toThrow("committed runtime");
		git("checkout", "--", "apps/example.ts");
		writeFiles(join(root, "apps"), { "new.ts": "untracked" });
		expect(() => committedRuntimeSha(root)).toThrow("committed runtime");
	});
	test("capture launcher isolates all paths and strips build overrides without mutating caller", () => {
		const caller = {
			FISHCUT_BUILD_SHA: "fake",
			FISHCUT_BUILD_STAMP: "fake",
			ELECTRON_RUN_AS_NODE: "1",
			FISHCUT_WEB_DIR: "/old",
			FISHCUT_PROJECTS_DIR: "/personal",
			FISHCUT_OUTPUT_DIR: "/personal/results",
		};
		const env = captureEnvironment("/tmp/owned", caller);
		expect(env.FISHCUT_BUILD_SHA).toBeUndefined();
		expect(env.FISHCUT_BUILD_STAMP).toBeUndefined();
		expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
		expect(env.FISHCUT_WEB_DIR).toBe("/tmp/owned/web");
		expect(env.FISHCUT_PROJECTS_DIR).toBe("/tmp/owned/projects");
		expect(env.FISHCUT_OUTPUT_DIR).toBe("/tmp/owned/results");
		expect(env.FISHCUT_DATA_DIR).toBe("/tmp/owned/data");
		expect(env.FISHCUT_SOCKET).toBe("/tmp/owned/d.sock");
		expect(caller.FISHCUT_BUILD_SHA).toBe("fake");
	});

	test("capture preparation removes its session folder when build or source recheck fails", () => {
		for (const failure of ["build", "source"]) {
			const dir = tempDir();
			expect(() =>
				prepareCaptureRuntime(
					dir,
					() => {
						writeFileSync(join(dir, "partial"), "build");
						if (failure === "build") throw new Error("build failed");
					},
					() => {
						throw new Error("source changed");
					},
				),
			).toThrow();
			expect(existsSync(dir)).toBe(false);
		}
		const dir = tempDir();
		prepareCaptureRuntime(
			dir,
			() => writeFileSync(join(dir, "built"), "ok"),
			() => {},
		);
		expect(existsSync(join(dir, "data"))).toBe(true);
		expect(readFileSync(join(dir, "built"), "utf8")).toBe("ok");
	});

	test("exception: reason, a tracked doc inside the repository and its anchor text", () => {
		const env = fakeEnv(SAMPLE_DIR);
		const exc = (step: Partial<Step>) =>
			checkVerdicts(withStep(step), env).problems;
		expect(exc({ reason: " " })).toEqual([
			"sample-1: exception without reason",
		]);
		expect(exc({ doc: "../outside.md" })).toEqual([
			"sample-1: doc ../outside.md is not a path inside the repository",
		]);
		expect(exc({ doc: "docs/no-such-doc.md" })).toEqual([
			"sample-1: doc docs/no-such-doc.md does not exist",
		]);
		expect(exc({ doc: "AGENTS.md", doc_anchor: "CapCut식 화면" })).toEqual([
			"sample-1: doc AGENTS.md is not tracked by git",
		]);
		expect(exc({ doc_anchor: "" })).toEqual([
			"sample-1: exception without doc_anchor (the text in scripts/proof/README.md that states it)",
		]);
		expect(exc({ doc_anchor: "no such sentence anywhere 12345" })).toEqual([
			'sample-1: doc scripts/proof/README.md does not contain "no such sentence anywhere 12345"',
		]);
	});

	test("captures: a helper-window-sized picture, a non-PNG and a missing field fail; duplicate ids fail", () => {
		const dir = tempDir();
		copyFileSync(join(SAMPLE_DIR, "fishcut.png"), join(dir, "fishcut.png"));
		writeSolidPng(join(dir, "small.png"), 183, 88, [0, 0, 0]);
		writeFileSync(join(dir, "note.png"), "not a png");
		const env = fakeEnv(dir);
		const one = (step: Partial<Step>) =>
			checkVerdicts(withStep(step), env).problems;
		expect(one({ capcut_ref: "small.png", verdict: "same" })).toEqual([
			"sample-1: capcut_ref small.png is 183x88, smaller than a whole window (640x400)",
		]);
		expect(one({ capcut_ref: "note.png", verdict: "same" })).toEqual([
			"sample-1: capcut_ref note.png is not a PNG",
		]);
		expect(one({ capcut_ref: "", verdict: "same" })).toEqual([
			"sample-1: capcut_ref is missing",
		]);
		const twice: VerdictFile = {
			schema: 1,
			steps: [
				{ ...sampleStep(), verdict: "same", capcut_ref: "fishcut.png" },
				{ ...sampleStep(), verdict: "same", capcut_ref: "fishcut.png" },
			],
		};
		expect(checkVerdicts(twice, env).problems).toEqual([
			"sample-1: step id is used twice",
		]);
	});

	test("the real environment: README anchor is tracked, HEAD is a commit, features come from features.json", () => {
		const env = repoEnv(SAMPLE, ["import"]);
		expect(checkVerdicts(load("verdicts.json"), env).ok).toBe(true);
		const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: REPO_ROOT })
			.stdout.toString()
			.trim();
		expect(env.hasCommit(head)).toBe(true);
		expect(env.hasCommit("0000000")).toBe(false);
		expect(env.features.has("segment-split")).toBe(true);
	});
});

describe("AC-14 through the Proof runner", () => {
	const runner = join(REPO_ROOT, "scripts/proof.sh");
	const ac14 = (verdicts: string, stages?: string) =>
		sh(["bash", runner, "14"], {
			FISHCUT_AC14_VERDICTS: verdicts,
			FISHCUT_AC14_STAGES: stages,
			FISHCUT_PROOF_HEAVY_LOCK: "",
		});

	test("PASS on the one-step sample, FAIL on each broken sample and on a missing file", async () => {
		const ok = await ac14(SAMPLE, "import");
		expect(ok.stdout.trim()).toBe(
			"PASS AC-14 1 steps: same 0, fixed 0, exception 1, open 0 (stages checked: import)",
		);
		expect(ok.code).toBe(0);
		for (const [name, reason] of [
			["broken-missing-capture.json", "fishcut_ref missing.png does not exist"],
			["broken-open.json", "verdict is open"],
			["broken-exception-no-doc.json", "exception without doc"],
		] as const) {
			const bad = await ac14(join(SAMPLE_DIR, name), "import");
			expect(bad.code).toBe(1);
			expect(bad.stdout.trim()).toStartWith(
				"FAIL AC-14 1 problems; first: sample-1: ",
			);
			expect(bad.stdout).toContain(reason);
		}
		const missing = await ac14(join(tempDir(), "verdicts.json"));
		expect(missing.code).toBe(1);
		expect(missing.stdout).toContain(
			"does not exist: record the flow steps first",
		);
	});
});

describe("comparison page", () => {
	test("renders every step with both captures linked relative to the page, the verdict and the doc", async () => {
		const out = join(tempDir(), "page", "comparison.html");
		const r = await sh([
			"bun",
			join(PROOF_DIR, "capcut-flow/page.ts"),
			"--verdicts",
			SAMPLE,
			"--out",
			out,
			"--stages",
			"import",
		]);
		expect(r.code).toBe(0);
		expect(r.stdout.trim()).toBe(out);
		const html = readFileSync(out, "utf8");
		const rel = (f: string) => join(SAMPLE_DIR, f);
		for (const f of ["reference.png", "fishcut.png"]) {
			const m = html.match(new RegExp(`src="([^"]*${f})"`));
			expect(m).not.toBeNull();
			expect(existsSync(join(out, "..", m?.[1] ?? ""))).toBe(true);
			expect(existsSync(rel(f))).toBe(true);
		}
		expect(html).toContain('<span class="badge exception">예외</span>');
		expect(html).toContain("scripts/proof/README.md");
		expect(html).toContain("검사 통과");
	});

	test("an unfinished file still renders and lists the problems", () => {
		const file = load("broken-open.json");
		const report = checkVerdicts(file, fakeEnv(SAMPLE_DIR));
		const html = renderPage(file, report, SAMPLE_DIR, SAMPLE_DIR);
		expect(html).toContain("검사 문제 1개");
		expect(html).toContain("sample-1: verdict is open");
		expect(html).toContain('<span class="badge open">미정</span>');
	});

	test("rows follow STAGES and show each stage's name from STAGE_LABELS", () => {
		const step = sampleStep();
		const file: VerdictFile = {
			schema: 1,
			steps: [
				{ ...step, step: "a-1", stage: "advanced" },
				{ ...step, step: "e-1", stage: "export" },
				{ ...step, step: "i-1", stage: "import" },
			],
		};
		const html = renderPage(
			file,
			checkVerdicts(file, fakeEnv(SAMPLE_DIR)),
			SAMPLE_DIR,
			SAMPLE_DIR,
		);
		const at = (id: string) => html.indexOf(`<tr id="${id}">`);
		expect(at("i-1")).toBeLessThan(at("e-1"));
		expect(at("e-1")).toBeLessThan(at("a-1"));
		expect(html).toContain(`<div class="stage">${STAGE_LABELS.advanced}</div>`);
	});
});

describe("window capture helpers", () => {
	const win = (
		id: number,
		pid: number,
		width: number,
		height: number,
		extra: Partial<WindowInfo> = {},
	): WindowInfo => ({
		id,
		pid,
		owner: "App",
		name: "",
		layer: 0,
		onscreen: true,
		alpha: 1,
		bounds: { x: 0, y: 0, width, height },
		...extra,
	});

	test("the main window is the pid's largest normal window, not the first small one", () => {
		const windows = [
			win(1, 10, 183, 88),
			win(2, 10, 1440, 900),
			win(3, 10, 1920, 1080, { layer: 25 }), // a menu or overlay layer
			win(4, 10, 1600, 1000, { alpha: 0 }),
			win(5, 11, 2000, 1200), // another program
		];
		const pick = pickMainWindow(windows, 10);
		expect(pick.window?.id).toBe(2);
		expect(pick.reason).toBe("window 2 1440x900 pt");
	});

	// 19216fcf6: process window order varies as menus, helpers and other apps appear.
	test("adding unrelated windows anywhere in the capture list preserves the editor selection", () => {
		for (const width of [600, 800, 1440]) {
			for (const height of [400, 540, 900]) {
				const editor = win(8, 12, width, height);
				const others = [
					win(1, 12, width - 1, height),
					win(2, 12, width * 2, height * 2, { onscreen: false }),
					win(3, 12, width * 2, height * 2, { alpha: 0 }),
					win(4, 12, width * 2, height * 2, { layer: 25 }),
					win(5, 13, width * 2, height * 2),
				];
				for (let mask = 0; mask < 1 << others.length; mask++) {
					const subset = others.filter((_, i) => mask & (1 << i));
					for (let i = 0; i <= subset.length; i++) {
						const windows = [...subset.slice(0, i), editor, ...subset.slice(i)];
						expect(pickMainWindow(windows, editor.pid).window?.id).toBe(
							editor.id,
						);
					}
				}
			}
		}
	});

	test("on-screen windows come before larger off-screen ones", () => {
		const pick = pickMainWindow(
			[win(1, 10, 1600, 1000, { onscreen: false }), win(2, 10, 1200, 800)],
			10,
		);
		expect(pick.window?.id).toBe(2);
	});

	test("only small windows: no main window, with the reason", () => {
		const pick = pickMainWindow(
			[win(1, 10, 183, 88), win(2, 10, 300, 200)],
			10,
		);
		expect(pick.window).toBeNull();
		expect(pick.reason).toBe(
			"pid 10's largest window 2 is 300x200 pt, smaller than 600x400",
		);
		expect(pickMainWindow([], 10).reason).toBe(
			"pid 10 has no normal window (0 windows in all)",
		);
	});

	test("PNG size round trip; the sample pictures are 800x500", () => {
		expect(pngSizeOf(solidPng(31, 17, [1, 2, 3]))).toEqual({
			width: 31,
			height: 17,
		});
		expect(
			pngSizeOf(new TextEncoder().encode("not a png at all, no")),
		).toBeNull();
		expect(pngSize(join(SAMPLE_DIR, "reference.png"))).toEqual({
			width: 800,
			height: 500,
		});
	});
});
