// AC-2 with an injected runner and a tiny fake golden: thresholds, golden matching, controls, the verdict lines.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ac2 } from "../src/capcut-proof/ac-2.ts";
import {
	parseShellAssignments,
	resolveDaemonEnv,
} from "../src/capcut-proof/ac-2-env.ts";
import {
	CONTROL_NAMES,
	goldenState,
	planControls,
} from "../src/capcut-proof/ac-2-pipeline.ts";
import {
	type CompareResult,
	evaluate,
	finalProblems,
	limitsFor,
	loadThresholds,
} from "../src/capcut-proof/ac-2-thresholds.ts";
import type { AcContext, Runner } from "../src/capcut-proof/types.ts";

const REPO = join(import.meta.dir, "../../..");
const temp = mkdtempSync(join(tmpdir(), "capcut-ac2-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const same: CompareResult = {
	video: {
		size_match: true,
		fps_match: true,
		frames_match: true,
		duration_diff_s: 0,
	},
	ssim: { mean: 1, p5: 1, min: 1 },
	audio: {
		present_a: true,
		present_b: true,
		correlation: 1,
		spectral: { lsd_db: 0 },
		loudness: { diff_lu: 0 },
	},
};

describe("thresholds", () => {
	const limits = limitsFor(loadThresholds(REPO), "any");
	test("an identical pair passes", () => {
		expect(evaluate(same, limits)).toEqual([]);
	});
	test("each broken metric is named with its value and limit", () => {
		const bad: CompareResult = {
			video: { ...same.video, frames_match: false, duration_diff_s: -0.2 },
			ssim: { mean: 0.5, p5: 0.4, min: 0.1 },
			audio: {
				present_a: true,
				present_b: true,
				correlation: 0.2,
				spectral: { lsd_db: 9 },
				loudness: { diff_lu: -3 },
			},
		};
		expect(evaluate(bad, limits).map((f) => f.metric)).toEqual([
			"video.frames_match",
			"video.duration_diff_s",
			"ssim.mean",
			"ssim.p5",
			"ssim.min",
			"audio.correlation",
			"audio.spectral_lsd_db",
			"audio.loudness_diff_lu",
		]);
	});
	test("a 29.97 fps golden passes when the frame count on the reference grid matches, and fails when it does not", () => {
		const fps = {
			...same,
			video: { ...same.video, fps_match: false, frames_match: false },
			normalise: { frames_a: 90, frames_b: 90, frames_match: true },
		};
		expect(evaluate(fps, limits)).toEqual([]);
		const off = {
			...fps,
			normalise: { frames_a: 90, frames_b: 88, frames_match: false },
		};
		expect(evaluate(off, limits).map((f) => f.metric)).toEqual([
			"video.frames_match",
		]);
	});
	test("sound on one side only fails; a missing measurement fails", () => {
		const half = { ...same, audio: { ...same.audio, present_b: false } };
		expect(evaluate(half as CompareResult, limits)[0]?.metric).toBe(
			"audio.present",
		);
		expect(
			evaluate({ ...same, ssim: null }, limits).map((f) => f.metric),
		).toContain("ssim.mean");
	});
	test("a per-draft limit replaces the common one for that draft only", () => {
		const t = {
			...loadThresholds(REPO),
			per_draft: { x: { video: { ssim_mean_min: 0.5 } } },
		};
		expect(limitsFor(t, "x").video.ssim_mean_min).toBe(0.5);
		expect(limitsFor(t, "y").video.ssim_mean_min).toBe(t.video.ssim_mean_min);
	});
});

describe("golden matching", () => {
	const goldens = join(temp, "goldens");
	const drafts = join(temp, "drafts");
	mkdirSync(goldens, { recursive: true });
	mkdirSync(join(drafts, "fishcut-test-a"), { recursive: true });
	writeFileSync(join(goldens, "a.mp4"), "fake golden");
	writeFileSync(join(drafts, "fishcut-test-a", "draft_info.json"), "{}");
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const entry = (over = {}) => ({
		tag: "a",
		file: "a.mp4",
		sha256: sha("fake golden"),
		draft_facts: { sha256: sha("{}") },
		problems: [],
		provenance: { made_by_fishcut: false, tags: {} },
		...over,
	});
	test("a matching manifest entry is usable", () => {
		expect(
			goldenState("a", "fishcut-test-a", goldens, [entry()], drafts).ok,
		).toBe(true);
	});
	test("no manifest, no entry, a changed golden or a changed draft are reasons", () => {
		const reason = (m: unknown) => {
			const s = goldenState("a", "fishcut-test-a", goldens, m as never, drafts);
			return s.ok ? "" : s.reason;
		};
		expect(reason(undefined)).toBe("missing golden a");
		expect(reason([])).toBe("missing golden a");
		expect(reason([entry({ sha256: sha("other") })])).toContain(
			"manifest hash",
		);
		expect(reason([entry({ draft_facts: { sha256: sha("x") } })])).toContain(
			"changed after golden a was exported",
		);
	});
});

describe("controls", () => {
	const doc = {
		assets: [
			{ id: "av", kind: "video", props: { has_audio: true } },
			{ id: "im", kind: "image" },
		],
		tracks: [
			{
				id: "t1",
				type: "visual",
				main: { magnet: true },
				segments: [
					{
						id: "s1",
						kind: "video",
						at_us: 0,
						duration_us: 5_000_000,
						asset_id: "av",
						props: { scale_x: 1, scale_y: 1 },
					},
				],
			},
		],
	};
	test("three controls: the main track's magnet goes off before the one-frame shift, 5 percent larger, 6 dB quieter", () => {
		const plans = planControls(doc);
		expect(plans.map((p) => p.name)).toEqual([
			"shift-1-frame",
			"scale-5-percent",
			"volume-minus-6-db",
			"mute-one-sound",
			"drop-one-text",
		]);
		expect(plans[0]?.commands).toEqual([
			{ type: "track.set_main", params: { track_id: "t1", magnet: false } },
			{ type: "segment.move", params: { segment_id: "s1", at_us: 33_333 } },
		]);
		expect(plans[1]?.commands).toEqual([
			{
				type: "segment.set_transform",
				params: { segment_id: "s1", props: { scale_x: 1.05, scale_y: 1.05 } },
			},
		]);
		expect(plans[2]?.commands).toEqual([
			{
				type: "segment.set_audio",
				params: { segment_id: "s1", props: { volume: 0.501 } },
			},
		]);
	});
	test("mute and text controls exist only for drafts with sound or text", () => {
		const withText = {
			...doc,
			tracks: [
				...doc.tracks,
				{
					id: "t2",
					type: "visual",
					segments: [
						{
							id: "s2",
							kind: "text",
							at_us: 0,
							duration_us: 1_000_000,
							asset_id: "x",
						},
					],
				},
			],
		};
		const plans = planControls(withText);
		expect(plans[3]?.commands).toEqual([
			{
				type: "segment.set_audio",
				params: { segment_id: "s1", props: { volume: 0 } },
			},
		]);
		expect(plans[4]?.commands).toEqual([
			{ type: "segment.delete", params: { segment_id: "s2" } },
		]);
		const bare = planControls({
			assets: [{ id: "im", kind: "image" }],
			tracks: [
				{
					id: "t",
					type: "visual",
					segments: [
						{
							id: "s",
							kind: "image",
							at_us: 0,
							duration_us: 1_000_000,
							asset_id: "im",
						},
					],
				},
			],
		});
		expect(bare[3]?.notApplicable).toBeDefined();
		expect(bare[4]?.notApplicable).toBeDefined();
	});
	test("a draft without video or sound says so instead of inventing a control", () => {
		const plans = planControls({ assets: [], tracks: [] });
		expect(
			plans.every((p) => p.commands === undefined && p.notApplicable),
		).toBe(true);
	});
});

describe("AC-2 verdict", () => {
	const root = join(temp, "repo");
	const goldens = join(temp, "g2");
	const drafts = join(temp, "d2");
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	beforeAll(() => {
		mkdirSync(join(root, "scripts/capcut-proof/testset"), { recursive: true });
		const limits = {
			video: {
				ssim_mean_min: 0.9,
				ssim_p5_min: 0.9,
				ssim_min_min: 0.9,
				duration_diff_s_max: 0.1,
			},
			audio: {
				correlation_min: 0.9,
				spectral_lsd_db_max: 3,
				loudness_diff_lu_max: 1,
			},
			per_draft: {},
		};
		// measured with these limits against the golden of draft one (written by the tests below)
		const record = JSON.stringify({
			limits,
			goldens: { one: sha("fake golden") },
			controls: Object.fromEntries(
				CONTROL_NAMES.map((n) => [
					n,
					{ drafts_measured: 2, drafts_caught: 2, drafts_against_golden: 2 },
				]),
			),
		});
		writeFileSync(join(root, "scripts/capcut-proof/controls.json"), record);
		writeFileSync(
			join(root, "scripts/capcut-proof/thresholds.json"),
			JSON.stringify({
				status: "final (test)",
				controls_record: {
					file: "scripts/capcut-proof/controls.json",
					sha256: sha(record),
				},
				...limits,
			}),
		);
		writeFileSync(
			join(root, "scripts/capcut-proof/testset/testset.json"),
			JSON.stringify({
				drafts: [
					{ tag: "one", name: "fishcut-test-one", seconds: 2 },
					{
						tag: "unsupported-probe",
						name: "fishcut-test-unsupported-probe",
						seconds: 2,
					},
				],
				compare_with_golden: ["one"],
				expected_compare_count: 1,
			}),
		);
		for (const name of ["fishcut-test-one", "fishcut-test-unsupported-probe"]) {
			mkdirSync(join(drafts, name), { recursive: true });
			writeFileSync(join(drafts, name, "draft_info.json"), "{}");
		}
		mkdirSync(goldens, { recursive: true });
		process.env.FISHCUT_DATA_DIR = join(temp, "data");
		process.env.FISHCUT_PROJECTS_DIR = join(temp, "projects");
		process.env.FISHCUT_CAPCUT_DRAFTS = drafts;
		process.env.FISHCUT_CAPCUT_GOLDEN_DIR = goldens;
	});
	const seen: string[][] = [];
	const runner =
		(compare: CompareResult): Runner =>
		async (command) => {
			seen.push([...command]);
			const sub = command[1];
			if (sub === "capcut") {
				const projectFlag = command[2] === "render" ? "--project-out" : "--out";
				const out = command[command.indexOf(projectFlag) + 1] as string;
				mkdirSync(out, { recursive: true });
				writeFileSync(join(out, "document.json"), JSON.stringify({ id: "x" }));
				mkdirSync(join(out, "exports"), { recursive: true });
				writeFileSync(join(out, "exports/render.mp4"), "fishcut render");
			}
			return {
				code: 0,
				stdout: sub === "compare" ? JSON.stringify(compare) : "",
				stderr: "",
				timedOut: false,
				ms: 1,
			};
		};
	const ctx = (run: Runner): AcContext => ({
		root,
		runDir: mkdtempSync(join(temp, "run-")),
		run,
		skipProof: false,
	});

	test("a draft without a golden fails with `missing golden <tag>` after the render still ran; the probe draft is not rendered", async () => {
		seen.length = 0;
		const r = await ac2(ctx(runner(same)));
		expect(r.pass).toBe(false);
		expect(r.summary).toStartWith("missing golden one");
		expect(r.summary).toContain("rendered=1 compared=0 within_thresholds=0");
		expect(r.detail).toMatchObject({
			counts: { drafts: 1, rendered: 1, compared: 0, within_thresholds: 0 },
			drafts: [{ status: "missing-golden" }],
		});
		expect(seen.some((c) => c[1] === "capcut" && c[2] === "render")).toBe(true);
		expect(seen.every((c) => !c.join(" ").includes("unsupported-probe"))).toBe(
			true,
		);
	});

	test("a golden whose hashes match passes, and one outside the limits names the draft and the metric", async () => {
		writeFileSync(join(goldens, "one.mp4"), "fake golden");
		writeFileSync(
			join(goldens, "manifest.json"),
			JSON.stringify({
				goldens: [
					{
						tag: "one",
						file: "one.mp4",
						sha256: sha("fake golden"),
						draft_facts: { sha256: sha("{}") },
						problems: [],
						provenance: { made_by_fishcut: false, tags: {} },
					},
				],
			}),
		);
		const ok = await ac2(ctx(runner(same)));
		expect(ok.summary).toContain("drafts=1 compared=1");
		expect(ok.pass).toBe(true);
		expect(ok.summary).toContain("rendered=1 within_thresholds=1");
		expect(ok.detail).toMatchObject({
			counts: { drafts: 1, rendered: 1, compared: 1, within_thresholds: 1 },
		});
		const worse = await ac2(
			ctx(runner({ ...same, ssim: { mean: 0.5, p5: 0.5, min: 0.5 } })),
		);
		expect(worse.pass).toBe(false);
		expect(worse.summary).toContain("one: ssim.mean 0.5 (needs >= 0.9)");
		expect(worse.detail).toMatchObject({
			counts: { drafts: 1, rendered: 1, compared: 1, within_thresholds: 0 },
		});
		const incomplete = await ac2(ctx(runner({ ...same, ssim: null })));
		expect(incomplete.pass).toBe(false);
		expect(incomplete.detail).toMatchObject({
			counts: { drafts: 1, rendered: 1, compared: 0, within_thresholds: 0 },
			drafts: [{ status: "failed", metrics: { ssim_mean: null } }],
		});
	});

	test("a failed render or exit zero without a movie counts neither as output nor as comparison", async () => {
		for (const [code, reason] of [
			[1, "render failed"],
			[0, "render produced no movie"],
		] as const) {
			const r = await ac2(
				ctx(async (argv) => {
					expect(argv.slice(1, 3)).toEqual(["capcut", "render"]);
					return { code, stdout: "", stderr: "", timedOut: false, ms: 1 };
				}),
			);
			expect(r.pass).toBe(false);
			expect(r.summary).toContain(reason);
			expect(r.detail).toMatchObject({
				counts: { drafts: 1, rendered: 0, compared: 0, within_thresholds: 0 },
				drafts: [{ status: "error", render_ms: 1 }],
			});
		}
	});

	test("with --calibrate a control counts as caught only when the plain render is inside the limits and the control outside", async () => {
		writeFileSync(join(goldens, "one.mp4"), "fake golden");
		writeFileSync(
			join(goldens, "manifest.json"),
			JSON.stringify({
				goldens: [
					{
						tag: "one",
						file: "one.mp4",
						sha256: sha("fake golden"),
						draft_facts: { sha256: sha("{}") },
						problems: [],
						provenance: { made_by_fishcut: false, tags: {} },
					},
				],
			}),
		);
		const doc = JSON.stringify({
			id: "x",
			assets: [{ id: "a", kind: "video", props: {} }],
			tracks: [
				{
					id: "t",
					type: "visual",
					segments: [
						{
							id: "s",
							kind: "video",
							at_us: 0,
							duration_us: 1_000_000,
							asset_id: "a",
						},
					],
				},
			],
		});
		const calibrating =
			(plain: CompareResult, control: CompareResult): Runner =>
			async (command, options) => {
				const r = await runner(same)(command, options);
				const projectFlag = command[2] === "render" ? "--project-out" : "--out";
				if (command[1] === "capcut")
					writeFileSync(
						join(
							command[command.indexOf(projectFlag) + 1] as string,
							"document.json",
						),
						doc,
					);
				if (command[1] !== "compare") return r;
				const pair = command.slice(2, 4).join(" ");
				const result = pair.includes("/noise/")
					? same
					: pair.includes("/control-")
						? control
						: plain;
				return { ...r, stdout: JSON.stringify(result) };
			};
		const at = (q: number): CompareResult => ({
			...same,
			ssim: { mean: q, p5: q, min: q },
		});
		const shift = (r: Awaited<ReturnType<typeof ac2>>) =>
			(
				r.detail as {
					calibration: { controls: Record<string, { drafts_caught: number }> };
				}
			).calibration.controls["shift-1-frame"];
		// e08ed3391: across generated baseline and changed-control pairs,
		// only an acceptable baseline paired with a failing control counts as caught.
		for (const baseline of [0.4, 0.95, 1])
			for (const changed of [0.35, 0.96]) {
				const verdict = await ac2({
					...ctx(calibrating(at(baseline), at(changed))),
					calibrate: true,
				});
				expect(shift(verdict)?.drafts_caught).toBe(
					baseline >= 0.9 && changed < 0.9 ? 1 : 0,
				);
			}
		// the plain render is already outside the limits (0.5 < 0.9): a worse control proves nothing about them
		const outside = await ac2({
			...ctx(calibrating(at(0.5), at(0.3))),
			calibrate: true,
		});
		expect(outside.pass).toBe(false);
		expect(outside.summary).toContain("one: control shift-1-frame not caught");
		expect(shift(outside)?.drafts_caught).toBe(0);
		// inside the limits, and the control outside them: caught
		const inside = await ac2({
			...ctx(calibrating(at(0.95), at(0.3))),
			calibrate: true,
		});
		expect(inside.summary).not.toContain("not caught");
		expect(shift(inside)?.drafts_caught).toBe(1);

		// the record this run wrote is what a final status points at: copied as it is, the reader accepts it
		const calibration = (
			inside.detail as {
				calibration: {
					controls: Record<string, { drafts_measured: number }>;
				};
			}
		).calibration;
		const measured = Object.entries(calibration.controls)
			.filter(([, c]) => c.drafts_measured > 0)
			.map(([name]) => name);
		expect(measured).toContain("shift-1-frame");
		const recordFile = "scripts/capcut-proof/controls.json";
		const thresholdsFile = join(root, "scripts/capcut-proof/thresholds.json");
		const saved = [
			readFileSync(join(root, recordFile), "utf8"),
			readFileSync(thresholdsFile, "utf8"),
		] as const;
		const record = JSON.stringify(calibration);
		writeFileSync(join(root, recordFile), record);
		writeFileSync(
			thresholdsFile,
			JSON.stringify({
				...JSON.parse(saved[1]),
				controls_record: { file: recordFile, sha256: sha(record) },
			}),
		);
		try {
			expect(
				finalProblems(root, loadThresholds(root), measured, {
					one: sha("fake golden"),
				}),
			).toEqual([]);
		} finally {
			writeFileSync(join(root, recordFile), saved[0]);
			writeFileSync(thresholdsFile, saved[1]);
		}
	});

	test("without the throwaway daemon's variables it refuses to run", async () => {
		const saved = [
			process.env.FISHCUT_DATA_DIR,
			process.env.FISHCUT_PROJECTS_DIR,
		];
		delete process.env.FISHCUT_DATA_DIR;
		delete process.env.FISHCUT_PROJECTS_DIR;
		const r = await ac2(ctx(runner(same)));
		process.env.FISHCUT_DATA_DIR = saved[0];
		process.env.FISHCUT_PROJECTS_DIR = saved[1];
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("no throwaway daemon");
	});

	test("a listed draft that is not in the folder is reported, and the others are still rendered and measured (#1497)", async () => {
		const file = join(root, "scripts/capcut-proof/testset/testset.json");
		const saved = readFileSync(file, "utf8");
		const set = JSON.parse(saved);
		set.drafts.push({ tag: "two", name: "fishcut-test-two", seconds: 2 });
		set.compare_with_golden = ["one", "two"];
		set.expected_compare_count = 2;
		writeFileSync(file, JSON.stringify(set));
		try {
			seen.length = 0;
			const r = await ac2(ctx(runner(same)));
			expect(r.pass).toBe(false);
			expect(r.summary).toContain(
				`two: draft fishcut-test-two is not in ${drafts}`,
			);
			expect(r.detail).toMatchObject({
				counts: { drafts: 2, rendered: 1, compared: 1, within_thresholds: 1 },
				drafts: [
					{ tag: "one", status: "ok" },
					{ tag: "two", status: "error" },
				],
			});
			expect(
				seen.some(
					(c) =>
						c[2] === "render" && c.some((a) => a.endsWith("fishcut-test-one")),
				),
			).toBe(true);
		} finally {
			writeFileSync(file, saved);
		}
	});
});

describe("daemon environment", () => {
	const ok: Runner = async () => ({
		code: 0,
		stdout: "{}",
		stderr: "",
		timedOut: false,
		ms: 1,
	});
	const down: Runner = async () => ({
		code: 1,
		stdout: "",
		stderr: "no daemon",
		timedOut: false,
		ms: 1,
	});
	const fresh = () => {
		const root = mkdtempSync(join(tmpdir(), "capcut-env-"));
		mkdirSync(join(root, ".capcut-proof"), { recursive: true });
		return root;
	};
	const record = (
		root: string,
		runDir: string,
		data: string,
		projects = join(runDir, "projects"),
	) => {
		mkdirSync(runDir, { recursive: true });
		writeFileSync(
			join(runDir, "env.sh"),
			`export FISHCUT_DATA_DIR='${data}'\nexport FISHCUT_PROJECTS_DIR='${projects}'\nexport FISHCUT_SOCKET='/tmp/x/daemon.sock'\nunset FISHCUT_KEEP_DAEMON\n`,
		);
		writeFileSync(
			join(root, ".capcut-proof/env.state"),
			`RUN_DIR='${runDir}'\nDATA_DIR='${data}'\nSOCKET='/tmp/x/daemon.sock'\nSOCKET_DIR='/tmp/x'\n`,
		);
	};

	// 48ed4a919: both explicit paths form one address; a complete saved address is read
	// only if neither is given and its daemon actually answers.
	test("generated environment and saved address combinations select at most one daemon", async () => {
		const root = fresh();
		record(
			root,
			join(root, ".capcut-proof/run space"),
			join(root, "data saved"),
			join(root, "projects saved"),
		);
		for (let mask = 0; mask < 4; mask++)
			for (const reachable of [false, true]) {
				const env = {
					...(mask & 1
						? { FISHCUT_DATA_DIR: join(root, "explicit-data") }
						: {}),
					...(mask & 2
						? { FISHCUT_PROJECTS_DIR: join(root, "explicit-projects") }
						: {}),
				};
				let asked = 0;
				const answer = await resolveDaemonEnv(
					root,
					env,
					async (cmd, options) => {
						asked++;
						return reachable ? ok(cmd, options) : down(cmd, options);
					},
				);
				expect(asked).toBe(mask === 0 ? 1 : 0);
				expect(answer.ok).toBe(mask === 3 || (mask === 0 && reachable));
				if (answer.ok)
					expect(answer.source).toBe(mask === 3 ? "environment" : "env.state");
			}
	});
	test("parses the assignments env-up.sh writes", () => {
		expect(
			parseShellAssignments("export A='1'\nB='two words'\nunset C\n# x\n"),
		).toEqual({ A: "1", B: "two words" });
	});
	test("variables already in the environment are used as they are", async () => {
		const r = await resolveDaemonEnv(
			"/nowhere",
			{ FISHCUT_DATA_DIR: "/a", FISHCUT_PROJECTS_DIR: "/b" },
			down,
		);
		expect(r).toEqual({ ok: true, env: {}, source: "environment" });
	});
	test("with none set the recorded env.state is read and the daemon is asked", async () => {
		const root = fresh();
		record(
			root,
			join(root, ".capcut-proof/run1"),
			join(root, ".capcut-proof/run1/daemon-data"),
		);
		const seen: string[][] = [];
		const r = await resolveDaemonEnv(root, {}, async (command, options) => {
			seen.push([...command, JSON.stringify(options.env)]);
			return ok(command, options);
		});
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.source).toBe("env.state");
			expect(r.env.FISHCUT_DATA_DIR).toBe(
				join(root, ".capcut-proof/run1/daemon-data"),
			);
		}
		expect(seen[0]?.slice(1, 4)).toEqual(["health", "--json", "--no-start"]);
		rmSync(root, { recursive: true, force: true });
	});
	test("no state, a state whose run folder is gone, and a state whose daemon does not answer all refuse", async () => {
		const none = fresh();
		expect(await resolveDaemonEnv(none, {}, ok)).toMatchObject({
			ok: false,
			problem: expect.stringContaining("env-up.sh"),
		});
		const gone = fresh();
		writeFileSync(
			join(gone, ".capcut-proof/env.state"),
			`RUN_DIR='${join(gone, "missing")}'\n`,
		);
		expect(await resolveDaemonEnv(gone, {}, ok)).toMatchObject({
			ok: false,
			problem: expect.stringContaining("stale"),
		});
		const dead = fresh();
		record(
			dead,
			join(dead, ".capcut-proof/r"),
			join(dead, ".capcut-proof/r/d"),
		);
		expect(await resolveDaemonEnv(dead, {}, down)).toMatchObject({
			ok: false,
			problem: expect.stringContaining("not answering"),
		});
		for (const d of [none, gone, dead])
			rmSync(d, { recursive: true, force: true });
	});
	test("the user's own Fishcut folders are refused from the environment and from the recorded state", async () => {
		const home = await resolveDaemonEnv(
			"/nowhere",
			{
				FISHCUT_DATA_DIR: "/home/fake-user/.fishcut",
				FISHCUT_PROJECTS_DIR: "/b",
			},
			ok,
		);
		expect(home).toMatchObject({
			ok: false,
			problem: expect.stringContaining("refusing"),
		});
		const root = fresh();
		record(
			root,
			join(root, ".capcut-proof/r"),
			join(root, ".capcut-proof/r/d"),
			"/home/fake-user/Movies/Fishcut",
		);
		expect(await resolveDaemonEnv(root, {}, ok)).toMatchObject({
			ok: false,
			problem: expect.stringContaining("refusing"),
		});
		rmSync(root, { recursive: true, force: true });
	});
	test("only one of the two variables is an error, not a silent fallback", async () => {
		expect(
			await resolveDaemonEnv("/nowhere", { FISHCUT_DATA_DIR: "/a" }, ok),
		).toMatchObject({ ok: false });
	});
});
