import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError } from "../provider.ts";
import { decomposeArgs, ReaVideoProvider } from "./rea-video.ts";

const dirs: string[] = [];
const ENV = [
	"FISHCUT_REA_VIDEO_BIN",
	"REA_VIDEO_HOME",
	"FISHCUT_REA_VIDEO_MAX_MS",
	"FISHCUT_GROUP_GRACE_MS",
	"REA_TEST_LOG",
	"REA_TEST_EXIT",
	"REA_TEST_SLEEP",
	"REA_VLM_API_KEY",
	"FISHCUT_API_FAKE_ONLY",
];
// the values this process started with (a runner may set FISHCUT_API_FAKE_ONLY), put back after each test
const START = new Map(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	for (const [k, v] of START)
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
});
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "rea-provider-"));
	dirs.push(d);
	return d;
};

/**
 * A stand-in rea-video: logs its argv and REA_VLM_API_KEY to $REA_TEST_LOG, writes a breakdown.json (version 9.9.9,
 * three shots, the second with OCR text, two ASR lines) and the shot frames into -o, may sleep (with a child that
 * sleeps too) and exits with $REA_TEST_EXIT. `review` writes review_tasks.json, `apply-review` a new breakdown.json.
 */
function fakeBin(d: string): string {
	const bin = join(d, "rea-video");
	writeFileSync(
		bin,
		`#!/bin/sh
printf '%s\\n' "$*" >> "$REA_TEST_LOG"
printf 'vlm_key=%s\\n' "$REA_VLM_API_KEY" >> "$REA_TEST_LOG"
cmd=$1
if [ -n "$REA_TEST_SLEEP" ]; then sleep "$REA_TEST_SLEEP" & sleep "$REA_TEST_SLEEP"; fi
if [ "$cmd" = review ]; then echo '{"shots":[{"id":"shot_001","priority":"high"},{"id":"shot_002","priority":"low"}]}' > "$2/review_tasks.json"; exit 0; fi
if [ "$cmd" = apply-review ]; then echo '{"summary":{"verdict":"reviewed"},"shots":[]}' > "$2/breakdown.json"; exit 0; fi
while [ "$1" != "-o" ]; do shift; done
shift; out=$1
mkdir -p "$out/shots"
: > "$out/shots/shot_002_first.jpg"
cat > "$out/breakdown.json" <<'JSON'
{"tool":{"name":"rea-video","version":"9.9.9"},"summary":{"duration":3,"verdict":"live_action"},
 "shots":[{"start":0,"text":{"items":[]},"assets":{"first_frame":"shots/shot_001_first.jpg"}},
          {"start":1.25,"text":{"items":[{"t":1.3,"text":"HELLO"}]},"assets":{"first_frame":"shots/shot_002_first.jpg"}},
          {"start":2.5}],
 "speech":{"ok":true,"engine":"sensevoice","lines":[{"start":0.2,"end":0.9,"text":"안녕"},{"start":1.4,"end":1.4,"text":"zero"}]},
 "analysis":{"vlm":{"status":"ok"}},
 "production_plan":{"units":[{"id":"G1"}]}}
JSON
exit \${REA_TEST_EXIT:-0}
`,
	);
	chmodSync(bin, 0o755);
	return bin;
}

function setup() {
	const d = temp();
	const video = join(d, "ref.mp4");
	writeFileSync(video, "fixture");
	const log = join(d, "log.txt");
	process.env.FISHCUT_REA_VIDEO_BIN = fakeBin(d);
	process.env.REA_VIDEO_HOME = join(d, "rea-home");
	process.env.REA_TEST_LOG = log;
	const work = join(d, "work");
	mkdirSync(work);
	return {
		d,
		video,
		work,
		log: () => (existsSync(log) ? readFileSync(log, "utf8") : ""),
	};
}

const request = (video: string, over: object = {}) => ({
	model: {} as never,
	video,
	duration_us: 3_000_000,
	language: "en" as const,
	transcript: false,
	...over,
});

describe("rea-video provider", () => {
	// 76db188a0: clipping a reference shortens or removes its ASR line, never extending it beyond the reference.
	test("a transcript line is the intersection of its observed interval with the reference", async () => {
		const s = setup();
		for (const duration of [
			1, 199_999, 200_000, 200_001, 500_000, 899_999, 900_000, 3_000_000,
		]) {
			const r = await new ReaVideoProvider().analyze(
				request(s.video, {
					duration_us: duration,
					full_analysis: true,
					transcript: true,
				}),
				{ workDir: s.work },
			);
			expect(r.lines, String(duration)).toEqual(
				duration <= 200_000
					? []
					: [
							{
								start_us: 200_000,
								end_us: Math.min(duration, 900_000),
								text: "안녕",
							},
						],
			);
		}
	});

	// d36294c08: report and OCR languages must stay within the CLI's vocabulary independently of ASR and VLM.
	test("language mapping is independent of the requested analysis modes", () => {
		for (const lang of ["auto", "en", "ko", "zh", "fr", "de"]) {
			for (const asr of [false, true]) {
				for (const vlm of [false, true]) {
					const args = decomposeArgs("video.mp4", "out", {
						language: lang,
						asr,
						vlm,
					});
					expect(args[args.indexOf("--lang") + 1]).toBe("en");
					expect(args[args.indexOf("--ocr-lang") + 1]).toBe(
						lang === "ko" ? "ko" : "zh",
					);
					expect(args.includes("--no-asr")).toBe(!asr);
					expect(args.includes("--vlm")).toBe(vlm);
				}
			}
		}
	});

	// e6a8c2f52, 9ddae45f0 (#1220): full-analysis approval applies to one use of the provider.
	test("paid and local analysis requests on the same provider each keep their own VLM settings", async () => {
		const s = setup();
		const p = new ReaVideoProvider();
		process.env.REA_VLM_API_KEY = "fixture-only";
		for (const fakeOnly of ["0", "1"]) {
			process.env.FISHCUT_API_FAKE_ONLY = fakeOnly;
			for (const full of [true, false]) {
				for (const allowPaid of [true, false]) {
					const before = s.log().length;
					await p.analyze(request(s.video, { full_analysis: full }), {
						workDir: s.work,
						allowPaid,
					});
					const log = s.log().slice(before);
					expect(log.includes(" --vlm")).toBe(full && allowPaid);
					expect(log.includes("vlm_key=fixture-only")).toBe(
						full && allowPaid && fakeOnly === "0",
					);
				}
			}
		}
	});
	test("default run: local only, cuts, version from breakdown.json, a fresh 분석 묶음", async () => {
		const s = setup();
		const out = join(s.d, "artifacts");
		mkdirSync(out);
		writeFileSync(join(out, "review_answers.json"), "{}"); // from an earlier analysis
		const r = await new ReaVideoProvider().analyze(
			request(s.video, { artifact_dir: out }),
			{ workDir: s.work },
		);
		expect(r.cuts_us).toEqual([1_250_000, 2_500_000]);
		expect(r.lines).toEqual([]);
		expect(s.log()).toContain("--lang en --ocr-lang zh --no-vlm --no-asr");
		expect(r.analysis?.metadata).toMatchObject({ version: "9.9.9" });
		expect(r.analysis?.transcript).toEqual({ status: "not_requested" });
		expect(r.analysis?.full_analysis).toMatchObject({ status: "disabled" });
		// audio is only what rea-video said (nothing here), never a made-up status
		expect(r.analysis?.audio).toBeNull();
		expect(existsSync(join(out, "breakdown.json"))).toBe(true);
		expect(existsSync(join(out, "fishcut-run.json"))).toBe(true);
		expect(existsSync(join(out, "review_answers.json"))).toBe(false);
	});

	test("a Korean reference gets Korean subtitle OCR and says its report is not Korean", async () => {
		const s = setup();
		const r = await new ReaVideoProvider().analyze(
			request(s.video, { language: "ko", transcript: true }),
			{ workDir: s.work },
		);
		expect(s.log()).toContain("--lang en --ocr-lang ko");
		expect(r.analysis?.language).toMatchObject({
			requested: "ko",
			report: "en",
			report_supported: false,
		});
		// a transcript was asked without full analysis: an empty list says why
		expect(r.analysis?.transcript).toEqual({ status: "needs_full_analysis" });
	});

	test("full analysis without a paid confirmation: ASR on, VLM off and its key blanked", async () => {
		const s = setup();
		process.env.REA_VLM_API_KEY = "vlm-secret-for-test";
		const r = await new ReaVideoProvider().analyze(
			request(s.video, { transcript: true, full_analysis: true }),
			{ workDir: s.work },
		);
		const log = s.log();
		expect(log).toContain("--no-vlm");
		expect(log).not.toContain("--no-asr");
		expect(log).toContain("vlm_key=\n");
		expect(r.lines).toEqual([
			{ start_us: 200_000, end_us: 900_000, text: "안녕" },
		]);
		expect(r.transcript_source).toContain("rea-video 9.9.9");
		expect(r.analysis?.full_analysis).toMatchObject({
			status: "partial",
			vlm: { status: "paid_not_allowed" },
		});
	});

	test("full analysis with a paid confirmation runs the VLM with the configured key", async () => {
		const s = setup();
		process.env.REA_VLM_API_KEY = "vlm-secret-for-test";
		delete process.env.FISHCUT_API_FAKE_ONLY;
		const notices: string[] = [];
		const r = await new ReaVideoProvider().analyze(
			request(s.video, { transcript: true, full_analysis: true }),
			{ workDir: s.work, allowPaid: true, notice: (m) => notices.push(m) },
		);
		expect(s.log()).toContain(" --vlm");
		expect(s.log()).toContain("vlm_key=vlm-secret-for-test");
		expect(notices.join("\n")).toContain("VLM");
		expect(r.analysis?.full_analysis).toMatchObject({
			status: "complete",
			vlm: { status: "ok" },
		});
	});

	test("FISHCUT_API_FAKE_ONLY=1 blanks the VLM variables even with full analysis and a paid confirmation", async () => {
		const s = setup();
		process.env.REA_VLM_API_KEY = "vlm-secret-for-test";
		process.env.FISHCUT_API_FAKE_ONLY = "1";
		await new ReaVideoProvider().analyze(
			request(s.video, { transcript: true, full_analysis: true }),
			{ workDir: s.work, allowPaid: true },
		);
		expect(s.log()).toContain(" --vlm");
		expect(s.log()).toContain("vlm_key=\n");
		expect(s.log()).not.toContain("vlm-secret-for-test");
	});

	test("a non-zero exit fails the run even when breakdown.json was written", async () => {
		const s = setup();
		process.env.REA_TEST_EXIT = "3";
		const out = join(s.d, "artifacts");
		const err = await new ReaVideoProvider()
			.analyze(request(s.video, { artifact_dir: out }), { workDir: s.work })
			.catch((e) => e);
		expect(err).toBeInstanceOf(ProviderError);
		expect((err as ProviderError).code).toBe("provider_failed");
		expect(existsSync(out)).toBe(false);
	});

	// e6a8c2f52 (#1220): ending a run early must not publish an artifact or poison the next run of that provider.
	test.each(["cancelled", "timeout", "provider_failed"] as const)(
		"a %s run leaves the next local analysis usable",
		async (reason) => {
			const s = setup();
			const provider = new ReaVideoProvider();
			const out = join(s.d, "analysis-result");
			const ac = new AbortController();
			if (reason === "provider_failed") process.env.REA_TEST_EXIT = "3";
			else process.env.REA_TEST_SLEEP = "10";
			if (reason === "timeout") process.env.FISHCUT_REA_VIDEO_MAX_MS = "180";
			process.env.FISHCUT_GROUP_GRACE_MS = "80";
			const timer =
				reason === "cancelled" ? setTimeout(() => ac.abort(), 180) : undefined;
			try {
				const r = await provider
					.analyze(request(s.video, { artifact_dir: out }), {
						workDir: s.work,
						signal: ac.signal,
					})
					.catch((e: unknown) => e);
				expect(r).toBeInstanceOf(ProviderError);
				expect((r as ProviderError).code).toBe(reason);
				expect(existsSync(out)).toBe(false);
			} finally {
				clearTimeout(timer);
				delete process.env.REA_TEST_SLEEP;
				delete process.env.REA_TEST_EXIT;
				delete process.env.FISHCUT_REA_VIDEO_MAX_MS;
			}
			const next = await provider.analyze(
				request(s.video, { artifact_dir: out }),
				{ workDir: s.work },
			);
			expect(next.cuts_us).toEqual([1_250_000, 2_500_000]);
			expect(existsSync(join(out, "breakdown.json"))).toBe(true);
		},
	);
	test("cancel stops rea-video and its child at once", async () => {
		const s = setup();
		// the number is this process's own (pgrep looks at every process of the machine, so a shared "31" meets the
		// sleeps of other test runs and other sessions)
		const sleepFor = `31.${process.pid}`;
		process.env.REA_TEST_SLEEP = sleepFor;
		process.env.FISHCUT_GROUP_GRACE_MS = "200";
		const ac = new AbortController();
		const started = Date.now();
		setTimeout(() => ac.abort(), 300);
		const err = await new ReaVideoProvider()
			.analyze(request(s.video), { workDir: s.work, signal: ac.signal })
			.catch((e) => e);
		expect((err as ProviderError).code).toBe("cancelled");
		expect(Date.now() - started).toBeLessThan(5000);
		const left = Bun.spawnSync([
			"pgrep",
			"-f",
			`sleep ${sleepFor}`,
		]).stdout.toString();
		expect(left.trim()).toBe("");
	});

	test("the time limit stops it like a cancel and says timeout", async () => {
		const s = setup();
		const sleepFor = `32.${process.pid}`;
		process.env.REA_TEST_SLEEP = sleepFor;
		process.env.FISHCUT_GROUP_GRACE_MS = "200";
		process.env.FISHCUT_REA_VIDEO_MAX_MS = "300";
		const err = await new ReaVideoProvider()
			.analyze(request(s.video), { workDir: s.work })
			.catch((e) => e);
		expect((err as ProviderError).code).toBe("timeout");
		const left = Bun.spawnSync([
			"pgrep",
			"-f",
			`sleep ${sleepFor}`,
		]).stdout.toString();
		expect(left.trim()).toBe("");
	});

	test("a missing program is tool_missing and available() never runs it", async () => {
		const s = setup();
		const p = new ReaVideoProvider();
		expect((await p.available()).ok).toBe(true);
		expect(s.log()).toBe(""); // looked up, not started
		process.env.FISHCUT_REA_VIDEO_BIN = join(s.d, "missing");
		expect((await p.available()).ok).toBe(false);
		const err = await p
			.analyze(request(s.video), { workDir: s.work })
			.catch((e) => e);
		expect((err as ProviderError).code).toBe("tool_missing");
	});

	test("review and apply-review: the reviewer is one --by= value even when it starts with -", async () => {
		const s = setup();
		const dir = join(s.d, "artifacts");
		mkdirSync(dir);
		writeFileSync(
			join(dir, "breakdown.json"),
			JSON.stringify({ source: { path: "ref.mp4", sha256_head: "head" } }),
		);
		const p = new ReaVideoProvider();
		const tasks = await p.prepareReview(dir, s.video, { workDir: s.work });
		expect(tasks).toMatchObject({ shots: [{ id: "shot_001" }, {}] });
		const applied = await p.applyReview(dir, s.video, "-o /tmp/x", {
			workDir: s.work,
		});
		expect(applied).toEqual({ summary: { verdict: "reviewed" }, labels: [] });
		expect(s.log()).toContain(`apply-review ${dir} --by=-o /tmp/x`);
		const bad = await p
			.applyReview(dir, s.video, "a\nb", { workDir: s.work })
			.catch((e) => e);
		expect((bad as ProviderError).code).toBe("bad_request");
	});

	test("decompose arguments", () => {
		expect(
			decomposeArgs("/v.mp4", "/o", { language: "auto", vlm: true, asr: true }),
		).toEqual([
			"decompose",
			"/v.mp4",
			"-o",
			"/o",
			"--lang",
			"en",
			"--ocr-lang",
			"zh",
			"--vlm",
		]);
	});
});
