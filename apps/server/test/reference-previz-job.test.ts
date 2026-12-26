// 프리비즈 job (#1438, #1588): the checks before any process starts. The shots are the caller's choice and must exist, a
// folder outside the project is only for the local socket, the model must be one the cozyclay provider serves, and
// the video whose frames are read must be there.
import { afterAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultProviders } from "@fishcut/core/providers";
import { referencePrevizJob } from "../src/reference-previz-jobs.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const FIXTURE = join(
	import.meta.dir,
	"../../../packages/core/providers/reference/fixtures/rea-breakdown.synthetic.json",
);
function bundle(withBreakdown = true): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcutprevizjob."));
	temps.push(dir);
	if (withBreakdown) copyFileSync(FIXTURE, join(dir, "breakdown.json"));
	writeFileSync(join(dir, "video.mp4"), "");
	return dir;
}
const video = (dir: string) => join(dir, "video.mp4");
const providers = createDefaultProviders();
const project = { dir: "/nowhere", doc: {} } as never;
const prepare = (params: object, local = true) =>
	referencePrevizJob(providers).prepare(
		project,
		params as never,
		{ local } as never,
	);
const code = (fn: () => unknown): string => {
	try {
		fn();
	} catch (error) {
		return (error as { body?: { code?: string } }).body?.code ?? String(error);
	}
	return "no error";
};

describe("reference.previz prepare", () => {
	test("named shots of a bundle folder are accepted for the local socket and get a run folder", () => {
		const dir = bundle();
		const p = prepare({
			bundle_dir: dir,
			video: video(dir),
			shots: ["1"],
			fps: 30,
		});
		expect(p.worker).toMatchObject({
			bundle_dir: dir,
			video: video(dir),
			shots: ["1"],
			fps: 30,
			model: "cozyclay-previz",
		});
		expect(String(p.worker.out)).toMatch(/^analysis\/previz\/bundle-run_/);
	});
	test("the video: given, else the one the 분석 묶음 names; none there is refused", () => {
		const dir = bundle();
		expect(code(() => prepare({ bundle_dir: dir, shots: ["1"] }))).toBe(
			"media_unavailable",
		);
		expect(
			code(() =>
				prepare({ bundle_dir: dir, video: "relative.mp4", shots: ["1"] }),
			),
		).toBe("bad_params");
		expect(
			code(() =>
				prepare({
					bundle_dir: dir,
					video: join(dir, "gone.mp4"),
					shots: ["1"],
				}),
			),
		).toBe("media_unavailable");
	});

	test("params.shots is capped and a huge range is refused without being expanded", () => {
		const ok = bundle();
		expect(
			code(() => prepare({ bundle_dir: ok, shots: Array(201).fill("1") })),
		).toBe("bad_params");
		expect(
			code(() => prepare({ bundle_dir: ok, shots: ["1".repeat(33)] })),
		).toBe("bad_params");
		const t0 = performance.now();
		expect(
			code(() => prepare({ bundle_dir: ok, shots: ["1-999999999"] })),
		).toBe("bad_shots");
		expect(performance.now() - t0).toBeLessThan(200);
	});

	test("refusals: no shots, an unknown shot, not local, relative path, both ids, unknown param, bad fps, wrong model, no breakdown", () => {
		const ok = bundle();
		expect(code(() => prepare({ bundle_dir: ok }))).toBe("bad_params");
		expect(code(() => prepare({ bundle_dir: ok, shots: [] }))).toBe(
			"bad_params",
		);
		expect(code(() => prepare({ bundle_dir: ok, shots: ["shot_999"] }))).toBe(
			"bad_shots",
		);
		expect(code(() => prepare({ bundle_dir: ok, shots: ["1"] }, false))).toBe(
			"local_only",
		);
		expect(code(() => prepare({ bundle_dir: "relative", shots: ["1"] }))).toBe(
			"bad_params",
		);
		expect(
			code(() => prepare({ bundle_dir: ok, reference_id: "r", shots: ["1"] })),
		).toBe("bad_params");
		expect(
			code(() => prepare({ bundle_dir: ok, shots: ["1"], extra: 1 })),
		).toBe("bad_params");
		expect(code(() => prepare({ bundle_dir: ok, shots: ["1"], fps: 0 }))).toBe(
			"bad_params",
		);
		expect(
			code(() =>
				prepare({ bundle_dir: ok, shots: ["1"], model: "blocks-kit" }),
			),
		).toBe("unknown_model");
		expect(
			code(() => prepare({ bundle_dir: bundle(false), shots: ["1"] })),
		).toBe("not_found");
	});
	test("a malformed analysis bundle is refused where every reader of the folder enters (#2539)", () => {
		const dir = bundle();
		// 26e62ea7e (#1438): an interrupted bundle write gets the same refusal at each offset and can be retried after completion.
		const original = readFileSync(FIXTURE, "utf8").trimEnd();
		for (const fraction of [0.01, 0.2, 0.37, 0.5, 0.73, 0.99]) {
			const interrupted = original.slice(
				0,
				Math.floor(original.length * fraction),
			);
			writeFileSync(join(dir, "breakdown.json"), interrupted);
			expect(
				code(() =>
					prepare({ bundle_dir: dir, video: video(dir), shots: ["1"] }),
				),
			).toBe("bad_params");
		}
		writeFileSync(join(dir, "breakdown.json"), original);
		expect(
			prepare({ bundle_dir: dir, video: video(dir), shots: ["1"] }).worker
				.shots,
		).toEqual(["1"]);
	});
});
