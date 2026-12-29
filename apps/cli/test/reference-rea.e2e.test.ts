// The rea-video reference model through the real daemon and CLI (#1220).
// A stand-in rea-video (packages/core/providers/test/fake-rea-video.sh, FISHCUT_REA_VIDEO_BIN) analyses the
// generated 3-second reference: 편집점 notes, the 분석 묶음 in the project, the start-time checks of 전체 분석 and
// 폰트 식별 (rea-video model only, key, paid confirmation), then 판독 준비 and 판독 반영 on the 분석 묶음 with a
// reviewer name that starts with "-". Keys live in memory (FISHCUT_KEY_STORE), no service is called.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE_REA = join(REPO, "packages/core/providers/test/fake-rea-video.sh");
let root: string;
let daemon: RunningDaemon;
let project: string;
let refId = "";
let log: string;

beforeAll(async () => {
	root = tempDir("fc-rea.");
	log = join(root, "rea.log");
	daemon = await startDaemon(root, {
		FISHCUT_REA_VIDEO_BIN: FAKE_REA,
		REA_VIDEO_HOME: join(root, "rea-home"),
		FAKE_REA_LOG: log,
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
	});
	project = join(root, "short");
	const video = join(root, "ref.mp4");
	await makeReferenceFixture(video);
	expect((await run(["create", project, "--name", "rea"])).code).toBe(0);
	const added = await run(["reference", "add", video]);
	expect(added.code, added.stderr).toBe(0);
	refId = added.json.reference_id;
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
const analyze = (params: object) =>
	run([
		"reference",
		"analyze",
		refId,
		"--params",
		JSON.stringify(params),
		"--wait",
	]);
const bundle = () =>
	join(project, "analysis", "references", refId, "rea-video");

describe("the rea-video reference model from the CLI", () => {
	test("analyze with rea-video leaves 편집점 notes, keeps the 분석 묶음 and says why the transcript is empty", async () => {
		const job = await analyze({ model: "rea-video-analysis" });
		expect(job.code, job.stderr).toBe(0);
		const result = job.json.job.result;
		expect(result).toMatchObject({
			reference_id: refId,
			model: "rea-video-analysis",
			cuts: 2,
			lines: 0,
		});
		expect(result.analysis.transcript).toEqual({
			status: "needs_full_analysis",
		});
		expect(result.analysis.metadata.version).toBe("0.0.0-fake");
		expect(readFileSync(log, "utf8")).toContain("--no-vlm --no-asr");
		expect(existsSync(join(bundle(), "breakdown.json"))).toBe(true);
		const run_ = JSON.parse(
			readFileSync(join(bundle(), "fishcut-run.json"), "utf8"),
		);
		expect(typeof run_.source_sha256).toBe("string");
		const notes = await run(["notes", "--reference", refId]);
		expect(notes.json.notes.map((n: { at_us: number }) => n.at_us)).toEqual([
			1_000_000, 2_000_000,
		]);
	});

	test("record prints the 분석 기록 of the 분석 묶음: shots, captions from the per-frame OCR, no loudness guesses", async () => {
		const got = await run(["reference", "record", refId]);
		expect(got.code, got.stderr).toBe(0);
		const record = got.json.record;
		expect(record).toMatchObject({
			schema: "fishcut.analysis-record",
			provider: "rea-video",
			provider_version: "0.0.0-fake",
		});
		expect(
			record.shots.map((s: { start_us: number; end_us: number }) => [
				s.start_us,
				s.end_us,
			]),
		).toEqual([
			[0, 1_000_000],
			[1_000_000, 2_000_000],
			[2_000_000, 3_000_000],
		]);
		expect(record.captions).toMatchObject([
			{ text: "HELLO", start_us: 1_100_000, source: "ocr_items" },
		]);
		const text = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"record",
			refId,
		]);
		expect(text.stdout).toContain("3 shots, 1 captions, 0 sfx events");
	});

	test("record of an unknown reference or one without a 분석 묶음 says what to run", async () => {
		const unknown = await run(["reference", "record", "asset_nope"]);
		expect(unknown.code).toBe(1);
		expect(unknown.json.error.code).toBe("not_found");
	});

	test("전체 분석 adds the transcript; its VLM stays off without a paid confirmation", async () => {
		const job = await analyze({
			model: "rea-video-analysis",
			full_analysis: true,
			language: "ko",
		});
		expect(job.code, job.stderr).toBe(0);
		const result = job.json.job.result;
		expect(result.lines).toBe(2);
		expect(result.analysis.full_analysis).toMatchObject({
			status: "partial",
			vlm: { status: "paid_not_allowed" },
		});
		expect(result.analysis.language).toMatchObject({
			report_supported: false,
		});
		const last = readFileSync(log, "utf8").trim().split("\n").at(-1) ?? "";
		expect(last).toContain("--ocr-lang ko --no-vlm");
		expect(last).not.toContain("--no-asr");
	});

	test("a paid confirmation allows the VLM for that one run", async () => {
		const full = { model: "rea-video-analysis", full_analysis: true };
		const vlm = async (params: object) => {
			const job = await analyze(params);
			expect(job.code, job.stderr).toBe(0);
			return job.json.job.result.analysis.full_analysis.vlm.status;
		};
		const flags = () =>
			readFileSync(log, "utf8").trim().split("\n").at(-1) ?? "";
		// asked for one, the stand-in still runs none and says "off"
		expect(await vlm({ ...full, confirm_paid: true })).toBe("off");
		expect(flags()).toContain(" --vlm");
		expect(await vlm(full)).toBe("paid_not_allowed");
		expect(flags()).toContain("--no-vlm");
	});

	test("the start refuses what cannot run: extras on another model, a font model without its key or without a paid confirmation", async () => {
		const other = await analyze({ full_analysis: true });
		expect(other.code).toBe(1);
		expect(other.json.error.code).toBe("bad_params");
		const noKey = await analyze({
			model: "rea-video-analysis",
			font_model: "whatfontis-identify",
			confirm_paid: true,
		});
		expect(noKey.json.error.code).toBe("key_missing");
		expect(noKey.stdout + noKey.stderr).toContain("WHATFONTIS_API_KEY");
		const set = await cli(
			daemon.dataDir,
			["keys", "set", "WHATFONTIS_API_KEY"],
			{
				stdin: "wfi-e2e-test-key",
			},
		);
		expect(set.code, set.stderr).toBe(0);
		const unpaid = await analyze({
			model: "rea-video-analysis",
			font_model: "whatfontis-identify",
		});
		expect(unpaid.json.error.code).toBe("paid_confirmation_required");
		// the catalog has no price for the font model: the estimate is unknown, and a limit refuses before any call (#1888)
		expect(unpaid.json.error.details.estimate).toEqual({
			unknown: "no_price",
			model: "whatfontis-identify",
		});
		expect(unpaid.stderr).toBe("");
		const limited = await analyze({
			model: "rea-video-analysis",
			font_model: "whatfontis-identify",
			confirm_paid: true,
			max_cost_usd: 0.5,
		});
		expect(limited.json.error.code).toBe("paid_cost_unknown");
		expect(limited.json.error.retryable).toBe(false);
		// the VLM of full analysis is a remote model outside the catalog: unknown as well
		const vlm = await analyze({
			model: "rea-video-analysis",
			full_analysis: true,
			confirm_paid: true,
			max_cost_usd: 0.5,
		});
		expect(vlm.json.error.code).toBe("paid_cost_unknown");
	});

	test("편집점 조사 stops at its question, the next analysis cuts by the answer, 핵심 순간 찾기 goes on the same way", async () => {
		const step = async (sub: string, params: object = {}) => {
			const got = await run([
				"reference",
				sub,
				refId,
				"--params",
				JSON.stringify(params),
				"--wait",
			]);
			expect(got.code, got.stderr).toBe(0);
			return got.json.job.result;
		};
		const fill = (file: string, answer: object) =>
			writeFileSync(
				join(bundle(), file),
				JSON.stringify({ filled: true, ...answer }),
			);
		const asked = await step("survey", { redo: true });
		expect(asked).toMatchObject({
			reference_id: refId,
			status: "waiting",
			open: [
				{
					task: "overview",
					images: ["survey/overview.jpg"],
					question_file: "survey/overview.task.json",
					answer_file: "survey/overview.answer.json",
				},
			],
		});
		fill(asked.open[0].answer_file, { gaps: { g01: "cut .9" } });
		expect(await step("survey")).toMatchObject({ status: "done", cuts: 2 });
		expect((await analyze({ model: "rea-video-analysis" })).code).toBe(0);
		expect(
			JSON.parse(readFileSync(join(bundle(), "fishcut-run.json"), "utf8"))
				.survey,
		).toBe("used");

		for (const answer of [
			{ moments: ["1.0-2.0 reveal .9 it changes"] },
			{ M1: { keep: "yes", reveal: "02" } },
			{ M1: { steps: ["*1.5 it changes"] } },
		]) {
			const waiting = await step("moments");
			expect(waiting.status).toBe("waiting");
			fill(waiting.open[0].answer_file, answer);
		}
		expect(await step("moments")).toMatchObject({
			status: "done",
			open: [],
			moments: [{ id: "M1", kind: "reveal", at_us: 1_500_000 }],
		});
		expect(existsSync(`${bundle()}.lock`)).toBe(false);

		const close = await step("tiles", { start_us: 0, end_us: 600_000 });
		expect(close.images).toEqual([
			"zoom/t0-600-50_1.jpg",
			"zoom/t0-600-50_2.jpg",
		]);
		for (const params of [
			{ start_us: 0, end_us: 600_000, every_us: 10_000 },
			{ start_us: 500_000, end_us: 400_000 },
			{ start_us: 0, end_us: 900_000_000 },
			{ start_us: 0, end_us: 600_000, focus: [0.5, 0, 0.2, 1] },
		]) {
			const refused = await run([
				"reference",
				"tiles",
				refId,
				"--params",
				JSON.stringify(params),
			]);
			expect(refused.json.error.code, JSON.stringify(params)).toBe(
				"bad_params",
			);
		}
	});

	test("판독 준비 writes the review files; 판독 반영 merges them with the reviewer as one --by value", async () => {
		const analysis = await analyze({ model: "rea-video-analysis" });
		expect(analysis.code, analysis.stderr).toBe(0);
		const prepared = await run([
			"reference",
			"review-prepare",
			refId,
			"--wait",
		]);
		expect(prepared.code, prepared.stderr).toBe(0);
		expect(prepared.json.job.result).toMatchObject({
			reference_id: refId,
			status: "complete",
			shots: 3,
			high_priority: 1,
		});
		expect(existsSync(join(bundle(), "review_answers.json"))).toBe(true);
		const missing = await run(["reference", "review-apply", refId, "--wait"]);
		expect(missing.json.error.code).toBe("bad_params");
		const applied = await run([
			"reference",
			"review-apply",
			refId,
			"--params",
			JSON.stringify({ reviewer: "-codex" }),
			"--wait",
		]);
		expect(applied.code, applied.stderr).toBe(0);
		expect(applied.json.job.result.summary).toMatchObject({
			verdict: "cg_3d",
			reviewed_by: "-codex",
		});
		expect(readFileSync(log, "utf8")).toContain("--by=-codex");
		// 3cccbee6a (#1220): prepare never needs a reviewer; apply preserves a supplied reviewer as one value.
		for (const reviewer of ["editor one", "콘텐츠 팀", "editing-team"]) {
			const response = await run([
				"reference",
				"review-apply",
				refId,
				"--params",
				JSON.stringify({ reviewer }),
				"--wait",
			]);
			expect(response.code, response.stderr).toBe(0);
			expect(response.json.job.result).toMatchObject({
				reviewer,
				summary: { reviewed_by: reviewer },
			});
		}
	});
});
