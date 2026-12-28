// Row 48 (#1302): the Proof never passes on nothing. Each test here fails on the harness before that row.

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
import { danglingTrack, draftInfo } from "@fishcut/core/capcut/proof-drafts";
import { changeLine } from "../src/capcut-edit/engine.ts";
import { ac1 } from "../src/capcut-proof/ac-1.ts";
import { ac2 } from "../src/capcut-proof/ac-2.ts";
import { resolveDaemonEnv } from "../src/capcut-proof/ac-2-env.ts";
import {
	CONTROL_NAMES,
	goldenState,
	loadTestSet,
} from "../src/capcut-proof/ac-2-pipeline.ts";
import {
	type CompareResult,
	evaluate,
	finalProblems,
	limitsFor,
	loadThresholds,
	type Thresholds,
} from "../src/capcut-proof/ac-2-thresholds.ts";
import { ac3, classifyTestDrafts } from "../src/capcut-proof/ac-3.ts";
import { spawnRunner } from "../src/capcut-proof/run.ts";
import type { AcContext, Runner } from "../src/capcut-proof/types.ts";
import {
	MIN_SNAPSHOT_DRAFTS,
	verifySnapshot,
} from "../src/capcut-resources.ts";

const REPO = join(import.meta.dir, "../../..");
const temp = mkdtempSync(join(tmpdir(), "capcut-vacuous-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const idle: Runner = async () => ({
	code: 0,
	stdout: "",
	stderr: "",
	timedOut: false,
	ms: 1,
});
const ctx = (root: string, run: Runner = idle): AcContext => ({
	root,
	runDir: join(temp, "run"),
	run,
	skipProof: false,
});
const withEnv = async <T>(
	env: Record<string, string>,
	body: () => Promise<T>,
): Promise<T> => {
	const saved: Record<string, string | undefined> = {};
	for (const [k, v] of Object.entries(env)) {
		saved[k] = process.env[k];
		process.env[k] = v;
	}
	try {
		return await body();
	} finally {
		for (const [k, v] of Object.entries(saved))
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
	}
};

// ---- the runner ---------------------------------------------------------------------------------------------------

describe("runner timeout", () => {
	// 1746e36f6: every worker spawned below the runner exits on timeout.
	test.each([1, 2, 4])(
		"ends the runner and all %i child processes at the time limit",
		async (fanout) => {
			const marker = `capcut-sleep-${process.pid}-${Date.now() % 100000}`;
			const t0 = Date.now();
			const r = await spawnRunner(
				[
					"bash",
					"-c",
					`${Array.from({ length: fanout }, () => `(exec -a ${marker} sleep 30) &`).join(" ")} wait`,
				],
				{ cwd: temp, timeoutMs: 400 },
			);
			expect(r.timedOut).toBe(true);
			expect(Date.now() - t0).toBeLessThan(6000);
			expect(
				Bun.spawnSync(["pgrep", "-f", marker]).stdout.toString().trim(),
			).toBe("");
		},
	);
	test("a grandchild that keeps the output open does not hold the result", async () => {
		const t0 = Date.now();
		const r = await spawnRunner(["bash", "-c", "sleep 30 & wait"], {
			cwd: temp,
			timeoutMs: 300,
		});
		expect(r.timedOut).toBe(true);
		expect(Date.now() - t0).toBeLessThan(6000);
	});
	test("normal commands still return their output", async () => {
		const r = await spawnRunner(
			["bash", "-c", "echo out; echo err >&2; exit 3"],
			{
				cwd: temp,
				timeoutMs: 5000,
			},
		);
		expect(r).toMatchObject({
			code: 3,
			stdout: "out\n",
			stderr: "err\n",
			timedOut: false,
		});
	});
});

// ---- thresholds ---------------------------------------------------------------------------------------------------

describe("thresholds must be complete", () => {
	const good = JSON.parse(
		readFileSync(join(REPO, "scripts/capcut-proof/thresholds.json"), "utf8"),
	);
	// biome-ignore lint/suspicious/noExplicitAny: the file is edited blindly to break it
	const load = (patch: (t: Record<string, any>) => void) => {
		const root = mkdtempSync(join(temp, "thr-"));
		mkdirSync(join(root, "scripts/capcut-proof"), { recursive: true });
		const t = structuredClone(good);
		patch(t);
		writeFileSync(
			join(root, "scripts/capcut-proof/thresholds.json"),
			JSON.stringify(t),
		);
		return () => loadThresholds(root);
	};
	test("a missing limit is refused, not read as no limit", () => {
		expect(load((t) => delete t.video.ssim_min_min)).toThrow(
			"video.ssim_min_min",
		);
		expect(load((t) => (t.audio = {}))).toThrow("audio.correlation_min");
		expect(load((t) => (t.audio.spectral_lsd_db_max = null))).toThrow(
			"must be a finite number",
		);
		expect(load((t) => (t.video.duration_diff_s_max = "0.1"))).toThrow(
			"must be a finite number",
		);
	});
	// 1746e36f6: no individual metric may silently become unbounded through a missing limit.
	test("each generated missing threshold is rejected by its exact metric path", () => {
		for (const group of ["video", "audio"] as const) {
			for (const key of Object.keys(good[group])) {
				expect(
					load((t) => {
						delete t[group][key];
					}),
				).toThrow(`${group}.${key}`);
			}
		}
	});
	test("an unknown limit name is refused", () => {
		expect(load((t) => (t.video.ssim_mean = 0.5))).toThrow("not a limit");
	});
	test("per_draft values are checked too and every change carries a reason", () => {
		expect(
			load(
				(t) =>
					(t.per_draft = { x: { video: { ssim_min_min: null }, reason: "r" } }),
			),
		).toThrow("per_draft.x.video.ssim_min_min");
		expect(
			load((t) => (t.per_draft = { x: { video: { ssim_min_min: 0.5 } } })),
		).toThrow("reason");
		expect(
			load(
				(t) =>
					(t.per_draft = {
						x: { video: { ssim_min_min: 0.5 }, reason: "blur probe" },
					}),
			),
		).not.toThrow();
	});
	test("a comparison against a missing limit fails instead of passing", () => {
		const limits = limitsFor(load(() => {})(), "any");
		const video: Record<string, number> = { ...limits.video };
		delete video.ssim_mean_min;
		const broken = { video, audio: limits.audio } as unknown as typeof limits;
		const bad: CompareResult = {
			video: {
				size_match: true,
				fps_match: true,
				frames_match: true,
				duration_diff_s: 0,
			},
			ssim: { mean: 0, p5: 0, min: 0 },
			audio: {
				present_a: true,
				present_b: true,
				correlation: 1,
				spectral: { lsd_db: 0 },
				loudness: { diff_lu: 0 },
			},
		};
		expect(
			evaluate(bad, broken).some(
				(f) => f.metric === "ssim.mean" && f.limit === "a numeric limit",
			),
		).toBe(true);
	});
	test("provisional limits are not final; final ones need a hash-checked record showing every control caught", () => {
		const t: Thresholds = load(() => {})();
		const goldens = { one: "a".repeat(64), two: "b".repeat(64) };
		expect(finalProblems(REPO, t, CONTROL_NAMES, goldens)[0]).toContain(
			"not final",
		);
		const root = mkdtempSync(join(temp, "fin-"));
		mkdirSync(join(root, "scripts/capcut-proof"), { recursive: true });
		const file = "scripts/capcut-proof/c.json";
		// biome-ignore lint/suspicious/noExplicitAny: each case breaks one part of a good record
		const judge = (patch: (r: Record<string, any>) => void = () => {}) => {
			const record = {
				limits: structuredClone({
					video: t.video,
					audio: t.audio,
					per_draft: t.per_draft,
				}),
				goldens,
				controls: Object.fromEntries(
					CONTROL_NAMES.map((n) => [
						n,
						{ drafts_measured: 2, drafts_caught: 2, drafts_against_golden: 2 },
					]),
				),
			};
			patch(record);
			const text = JSON.stringify(record);
			writeFileSync(join(root, file), text);
			return finalProblems(
				root,
				{ ...t, status: "final", controls_record: { file, sha256: sha(text) } },
				CONTROL_NAMES,
				goldens,
			).join(" ");
		};
		// e08ed3391: a calibration receipt belongs to one set of limits and one golden set.
		for (let mask = 0; mask < 4; mask++) {
			const problems = judge((r) => {
				if (mask & 1) r.limits.video.ssim_mean_min = 0.123456;
				if (mask & 2) r.goldens = { ...r.goldens, one: "d".repeat(64) };
			});
			expect(problems === "").toBe(mask === 0);
		}
		expect(judge()).toBe("");
		const text = readFileSync(join(root, file), "utf8");
		expect(
			finalProblems(
				root,
				{
					...t,
					status: "final",
					controls_record: { file, sha256: "0".repeat(64) },
				},
				CONTROL_NAMES,
				goldens,
			)[0],
		).toContain("sha256");
		expect(text).toContain("drafts_against_golden");
		const weak = judge((r) => {
			r.controls = {
				[CONTROL_NAMES[0] as string]: {
					drafts_measured: 2,
					drafts_caught: 1,
					drafts_against_golden: 2,
				},
			};
		});
		expect(weak).toContain("not caught on every draft");
		expect(weak).toContain("was not measured");
		// the limits were loosened after the record was made: the record no longer says they catch the controls
		expect(
			judge((r) => {
				r.limits.video.ssim_mean_min = 0.5;
			}),
		).toContain("other limits");
		// a record without the limits it was measured against says nothing about these limits
		expect(
			judge((r) => {
				delete r.limits;
			}),
		).toContain("other limits");
		// measured Fishcut against Fishcut (no golden) on some draft
		expect(
			judge((r) => {
				r.controls[CONTROL_NAMES[1] as string].drafts_against_golden = 1;
			}),
		).toContain("not against a CapCut golden");
		// measured against goldens that are not the ones in force now
		expect(
			judge((r) => {
				r.goldens = { one: "a".repeat(64), two: "c".repeat(64) };
			}),
		).toContain("other goldens");
	});
	test("the committed file is complete, so AC-2 can only fail for real reasons", () => {
		expect(load(() => {})).not.toThrow();
	});
});

// ---- AC-2: nothing to compare is a FAIL; golden provenance --------------------------------------------------------

describe("AC-2 never passes on nothing", () => {
	const spec = (over: Record<string, unknown>) => {
		const root = mkdtempSync(join(temp, "ac2-"));
		mkdirSync(join(root, "scripts/capcut-proof/testset"), { recursive: true });
		writeFileSync(
			join(root, "scripts/capcut-proof/thresholds.json"),
			readFileSync(join(REPO, "scripts/capcut-proof/thresholds.json")),
		);
		writeFileSync(
			join(root, "scripts/capcut-proof/testset/testset.json"),
			JSON.stringify({
				drafts: [{ tag: "one", name: "fishcut-test-one", seconds: 2 }],
				compare_with_golden: ["one"],
				expected_compare_count: 1,
				...over,
			}),
		);
		return root;
	};
	test("an empty compare list, an unknown tag, a wrong count, a repeated tag each fail with their reason", async () => {
		for (const [over, text] of [
			[
				{ compare_with_golden: [], expected_compare_count: 0 },
				"compare_with_golden is empty",
			],
			[
				{ compare_with_golden: ["two"], expected_compare_count: 1 },
				"not in drafts: two",
			],
			[{ expected_compare_count: 2 }, "expected_compare_count is 2"],
			[
				{ compare_with_golden: ["one", "one"], expected_compare_count: 2 },
				"twice",
			],
		] as const) {
			const r = await ac2(ctx(spec(over)));
			expect(r.pass).toBe(false);
			expect(r.summary).toContain(text);
		}
		expect(() => loadTestSet(spec({ compare_with_golden: [] }))).toThrow();
	});
	test("the committed test set promises as many drafts as it compares", () => {
		const set = loadTestSet(REPO);
		expect(set.expected_compare_count).toBe(set.compare_with_golden.length);
	});
	test("provisional thresholds make a run with everything else in order FAIL", async () => {
		const root = spec({});
		const goldens = join(temp, "g-prov");
		const drafts = join(temp, "d-prov");
		mkdirSync(goldens, { recursive: true });
		mkdirSync(join(drafts, "fishcut-test-one"), { recursive: true });
		writeFileSync(join(drafts, "fishcut-test-one/draft_info.json"), "{}");
		writeFileSync(join(goldens, "one.mp4"), "g");
		writeFileSync(
			join(goldens, "manifest.json"),
			JSON.stringify({
				goldens: [
					{
						tag: "one",
						file: "one.mp4",
						sha256: sha("g"),
						draft_facts: { sha256: sha("{}") },
						problems: [],
						provenance: { made_by_fishcut: false, tags: {} },
					},
				],
			}),
		);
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
		const run: Runner = async (command) => {
			if (command[1] === "capcut" && command.includes("--out")) {
				const projectFlag = command[2] === "render" ? "--project-out" : "--out";
				const out = command[command.indexOf(projectFlag) + 1] as string;
				mkdirSync(join(out, "exports"), { recursive: true });
				writeFileSync(join(out, "document.json"), JSON.stringify({ id: "x" }));
				writeFileSync(join(out, "exports/render.mp4"), "render");
			}
			return {
				code: 0,
				stdout: command[1] === "compare" ? JSON.stringify(same) : "",
				stderr: "",
				timedOut: false,
				ms: 1,
			};
		};
		const r = await withEnv(
			{
				FISHCUT_DATA_DIR: join(temp, "dd"),
				FISHCUT_PROJECTS_DIR: join(temp, "pp"),
				FISHCUT_CAPCUT_DRAFTS: drafts,
				FISHCUT_CAPCUT_GOLDEN_DIR: goldens,
			},
			() => ac2(ctx(root, run)),
		);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("thresholds: thresholds are");
	});
});

describe("golden provenance", () => {
	const goldens = join(temp, "g-prov2");
	const drafts = join(temp, "d-prov2");
	beforeAll(() => {
		mkdirSync(goldens, { recursive: true });
		mkdirSync(join(drafts, "fishcut-test-a"), { recursive: true });
		writeFileSync(join(drafts, "fishcut-test-a/draft_info.json"), "{}");
		writeFileSync(join(goldens, "a.mp4"), "golden");
	});
	const entry = (over: Record<string, unknown> = {}) => ({
		tag: "a",
		file: "a.mp4",
		sha256: sha("golden"),
		draft_facts: { sha256: sha("{}") },
		problems: [],
		provenance: { made_by_fishcut: false, tags: {} },
		...over,
	});
	const state = (e: unknown, own?: string) => {
		const s = goldenState(
			"a",
			"fishcut-test-a",
			goldens,
			[e as never],
			drafts,
			own,
		);
		return s.ok ? "ok" : s.reason;
	};
	test("a golden with manifest problems is refused", () => {
		expect(
			state(entry({ problems: ["size 100x100, expected 1080x1920"] })),
		).toContain("manifest problems");
	});
	test("a golden without provenance, or one that names Fishcut, is refused", () => {
		expect(state(entry({ provenance: undefined }))).toContain("no provenance");
		expect(
			state(entry({ provenance: { made_by_fishcut: true, tags: {} } })),
		).toContain("not made by CapCut");
	});
	test("Fishcut's own render passed off as the golden is refused (same bytes)", () => {
		expect(state(entry(), sha("golden"))).toContain("byte-identical");
		expect(state(entry(), sha("other render"))).toBe("ok");
	});
});

// ---- AC-1 / AC-3: the snapshot is the one its manifest describes --------------------------------------------------

function makeSnapshot(
	root: string,
	over: {
		count?: number;
		versions?: string[];
		draftInfo?: (i: number) => object;
	} = {},
): string {
	const dir = join(root, "2026-01-01");
	const count = over.count ?? MIN_SNAPSHOT_DRAFTS;
	const drafts = [];
	for (let i = 0; i < count; i++) {
		const folder = `d${String(i).padStart(3, "0")}`;
		const text = JSON.stringify(
			over.draftInfo ? over.draftInfo(i) : draftInfo(),
		);
		mkdirSync(join(dir, "drafts", folder), { recursive: true });
		writeFileSync(join(dir, "drafts", folder, "draft_info.json"), text);
		drafts.push({
			folder,
			last_modified_app_version: (over.versions ?? ["8.5.0", "9.8.0"])[
				i % 2 === 0 ? 1 : 0
			],
			files: {
				"draft_info.json": {
					sha256: sha(text),
					bytes: Buffer.byteLength(text),
				},
			},
		});
	}
	writeFileSync(
		join(dir, "manifest.json"),
		JSON.stringify({ draft_count: count, drafts }),
	);
	return dir;
}

describe("snapshot verification", () => {
	// 1746e36f6: independently changing bytes, adding an unlisted file and losing a listed folder each leave evidence.
	test("the verifier identifies exactly the generated differences from its recorded snapshot", () => {
		for (let mask = 0; mask < 8; mask++) {
			const folder = makeSnapshot(mkdtempSync(join(temp, "snapshot-matrix-")));
			if (mask & 1)
				writeFileSync(
					join(folder, "drafts/d001/draft_info.json"),
					'{"changed":true}',
				);
			if (mask & 2) writeFileSync(join(folder, "drafts/d002/extra.json"), "{}");
			if (mask & 4) rmSync(join(folder, "drafts/d003"), { recursive: true });
			const checked = verifySnapshot(folder);
			expect(checked.ok).toBe(mask === 0);
			const details = checked.problems.join(" | ");
			for (const [i, description] of [
				"d001/draft_info.json",
				"d002/extra.json is on disk but not in the manifest",
				"d003 listed but missing",
			].entries()) {
				expect(details.includes(description)).toBe(Boolean(mask & (1 << i)));
			}
		}
	});
	test("a snapshot that matches its manifest is ok", () => {
		const v = verifySnapshot(makeSnapshot(mkdtempSync(join(temp, "snap-"))));
		expect(v.problems).toEqual([]);
		expect(v.ok).toBe(true);
		expect(v.savedBy98).toBeGreaterThan(0);
	});
	test("a changed file, an extra file, a missing draft, too few drafts and no 9.8.0 draft are each named", () => {
		const dir = makeSnapshot(mkdtempSync(join(temp, "snap-")));
		writeFileSync(join(dir, "drafts/d001/draft_info.json"), '{"changed":1}');
		writeFileSync(join(dir, "drafts/d002/extra.json"), "{}");
		rmSync(join(dir, "drafts/d003"), { recursive: true });
		const text = verifySnapshot(dir).problems.join(" | ");
		expect(text).toContain("d001/draft_info.json");
		expect(text).toContain(
			"d002/extra.json is on disk but not in the manifest",
		);
		expect(text).toContain("d003 listed but missing");
		const few = verifySnapshot(
			makeSnapshot(mkdtempSync(join(temp, "snap-")), { count: 3 }),
		);
		expect(few.problems.join(" ")).toContain("at least 49 expected");
		const old = verifySnapshot(
			makeSnapshot(mkdtempSync(join(temp, "snap-")), {
				versions: ["8.5.0", "9.7.1"],
			}),
		);
		expect(old.problems.join(" ")).toContain("no draft saved by CapCut 9.8.0");
	});
	test("an empty manifest fails", () => {
		const dir = makeSnapshot(mkdtempSync(join(temp, "snap-")));
		writeFileSync(join(dir, "manifest.json"), "{}");
		expect(verifySnapshot(dir).ok).toBe(false);
	});
	test("AC-1 and AC-3 refuse a snapshot whose manifest is empty, instead of passing on what is there", async () => {
		const root = mkdtempSync(join(temp, "snap-"));
		writeFileSync(join(makeSnapshot(root), "manifest.json"), "{}");
		for (const check of [ac1, ac3]) {
			const r = await withEnv({ FISHCUT_CAPCUT_SNAPSHOT_DIR: root }, () =>
				check(ctx(REPO)),
			);
			expect(r.pass).toBe(false);
			expect(r.summary).toContain("does not match its manifest");
		}
	});
});

// ---- AC-3: unknown kinds and dangling references fail; the probe draft is required --------------------------------

describe("AC-3 classification fails honestly", () => {
	const run3 = async (draftInfo: (i: number) => object) => {
		const root = mkdtempSync(join(temp, "ac3-"));
		makeSnapshot(root, { draftInfo });
		return withEnv({ FISHCUT_CAPCUT_SNAPSHOT_DIR: root }, () => ac3(ctx(REPO)));
	};
	test("a new resource kind is unclassified, not a documented not-supported", async () => {
		const r = await run3((i) =>
			draftInfo(i === 0 ? { capcut_10_new_kind: [{ id: "zz1" }] } : {}),
		);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain(
			"1 unclassified resources (unknown kinds included)",
		);
	});
	test("a reference to a resource that does not exist fails", async () => {
		const r = await run3((i) =>
			draftInfo({}, i === 0 ? [danglingTrack()] : []),
		);
		expect(r.pass).toBe(false);
		expect(r.summary).toContain("1 references to resources that do not exist");
	});
	// #1560 (96d8fc69a): each ordinary proof fixture declares its own allowed not-supported features.
	test("each generated per-fixture allow list applies only to its own draft", () => {
		const root = mkdtempSync(join(temp, "fixture-policy-"));
		const specDir = join(root, "scripts/capcut-proof/testset");
		mkdirSync(specDir, { recursive: true });
		const names = ["one", "two", "three"];
		for (const name of names) mkdirSync(join(root, name));
		for (let present = 0; present < 8; present++) {
			for (const [i, name] of names.entries()) {
				const resources: Record<string, unknown[]> =
					present & (1 << i) ? { digital_humans: [{ id: "h" }] } : {};
				writeFileSync(
					join(root, name, "draft_info.json"),
					JSON.stringify(draftInfo(resources)),
				);
			}
			for (let allowed = 0; allowed < 8; allowed++) {
				const drafts = names.map((name, i) => ({
					name,
					tag: name,
					features: [],
					allowed_not_supported: allowed & (1 << i) ? ["ai-server"] : [],
				}));
				writeFileSync(
					join(specDir, "testset.json"),
					JSON.stringify({ drafts }),
				);
				const result = classifyTestDrafts(root, [], root);
				expect(result.checked).toBe(names.length);
				const mismatched = names.filter(
					(_, i) => (present ^ allowed) & (1 << i),
				);
				expect(result.problems.map((problem) => problem.split(" ")[0])).toEqual(
					mismatched,
				);
			}
		}
	});

	test("the probe draft must show each expected not-supported feature, other test drafts none, and every test draft must exist", () => {
		const dir = mkdtempSync(join(temp, "probe-"));
		const spec = JSON.parse(
			readFileSync(
				join(REPO, "scripts/capcut-proof/testset/testset.json"),
				"utf8",
			),
		) as { drafts: { name: string }[] };
		for (const d of spec.drafts) {
			mkdirSync(join(dir, d.name), { recursive: true });
			writeFileSync(
				join(dir, d.name, "draft_info.json"),
				JSON.stringify(draftInfo()),
			);
		}
		const r = classifyTestDrafts(REPO, [], dir);
		expect(r.checked).toBe(spec.drafts.length);
		expect(r.problems.join(" ")).toContain(
			"fishcut-test-unsupported-probe lacks the expected not-supported features",
		);
		writeFileSync(
			join(dir, "fishcut-test-bundle1-timing/draft_info.json"),
			JSON.stringify(draftInfo({ digital_humans: [{ id: "h" }] })),
		);
		expect(classifyTestDrafts(REPO, [], dir).problems.join(" ")).toContain(
			"has not-supported records (ai-server)",
		);
		rmSync(join(dir, "fishcut-test-real-short"), { recursive: true });
		expect(classifyTestDrafts(REPO, [], dir).problems.join(" ")).toContain(
			"fishcut-test-real-short is not in",
		);
	});
});

// #1979: a planned app edit may be absent. Its presence requires an explicit observation on that exact fixture.
test("AC-3 distinguishes an in-app plan from an actual not-supported observation", () => {
	const root = mkdtempSync(join(temp, "observation-"));
	const spec = join(root, "scripts/capcut-proof/testset");
	mkdirSync(spec, { recursive: true });
	const names = ["planned", "observed"];
	const feature = "ai-server";
	writeFileSync(
		join(spec, "testset.json"),
		JSON.stringify({
			drafts: names.map((name) => ({
				tag: name,
				name,
				features: [feature],
				in_app: [feature],
				allowed_not_supported: name === "observed" ? [feature] : [],
			})),
		}),
	);
	for (const name of names) mkdirSync(join(root, name));
	const observed = draftInfo({ digital_humans: [{ id: "human" }] });
	for (const present of [[], ["planned"], ["observed"], names]) {
		for (const name of names)
			writeFileSync(
				join(root, name, "draft_info.json"),
				JSON.stringify(present.includes(name) ? observed : draftInfo()),
			);
		const result = classifyTestDrafts(root, [], root);
		expect(result.checked).toBe(2);
		const expected = [];
		if (present.includes("planned"))
			expected.push(
				"planned has not-supported records (ai-server); allowed for this fixture: none",
			);
		if (!present.includes("observed"))
			expected.push(
				"observed is missing its declared not-supported records ai-server",
			);
		expect(result.problems).toEqual(expected);
	}
});

// ---- the daemon environment refuses the user's folders however they are written -----------------------------------

describe("user folders are refused after normalising the path", () => {
	const refused = async (path: string) => {
		const r = await resolveDaemonEnv(
			temp,
			{ FISHCUT_DATA_DIR: path, FISHCUT_PROJECTS_DIR: join(temp, "p") },
			idle,
		);
		return !r.ok && r.problem.includes("refusing");
	};
	const home = process.env.HOME ?? "";
	test("double slashes, dot segments, other case and `..` all count", async () => {
		expect(await refused(`${home}/.fishcut`)).toBe(true);
		expect(await refused(`${home}/.fishcut//data`)).toBe(true);
		expect(await refused(`${home}/.fishcut/./data`)).toBe(true);
		expect(await refused(`${home}/movies/fishcut/x`)).toBe(true);
		expect(await refused(`${home}/.fishcut/other/../data`)).toBe(true);
		expect(await refused(join(temp, "ok"))).toBe(false);
	});
});

// ---- an edit's output shows the values it changed -----------------------------------------------------------------

describe("change lines", () => {
	test("a look edit names the prop and its old and new value", () => {
		const facts = (opacity: number) => ({
			track: "t",
			kind: "text",
			at_us: 0,
			duration_us: 2_000_000,
			props: { opacity },
		});
		const line = changeLine({
			node: "segment",
			id: "s1",
			change: "update",
			before: facts(1),
			after: facts(0.5),
		} as never);
		expect(line).toContain("[opacity 1 -> 0.5]");
	});
});
