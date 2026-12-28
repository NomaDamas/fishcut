// What `fishcut hf` adds to the person's HyperFrames arguments (hyperframes-command.ts, #2280): the caption band of
// `hf check` from safe-zones.json and the snapshot arguments of runtime.json. Ported from the Python tests of
// `./fishcut hf` (scripts/tools/fishcut_tools.py hf_check_band, safe_area.caption_zone), which this replaces.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HYPERFRAMES_RUNTIME, readRuntime } from "./hyperframes.ts";
import {
	captionZone,
	checkBand,
	commonRect,
	HF_CHECK_SAMPLES,
	hfArguments,
	isPortrait,
	readSafeZones,
	type SafeZones,
} from "./hyperframes-command.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-hf-command."));
	dirs.push(d);
	return d;
};

/** Numbers that are not the real ones: the rules are tested here, the real numbers only in the JSON file. */
function zones(topBottomLeftRight: Record<string, number[]>): SafeZones {
	return {
		canvas: { width: 1080, height: 1920, aspectTolerance: 0.01 },
		community: {
			platforms: Object.fromEntries(
				Object.entries(topBottomLeftRight).map(
					([id, [top = 0, bottom = 0, left = 0, right = 0]]) => [
						id,
						{ margins: { top, bottom, left, right } },
					],
				),
			),
		},
	};
}
const MADE_UP = zones({ a: [10, 20, 30, 40], b: [50, 60, 70, 80] });

function page(folder: string, width: number, height: number): string {
	mkdirSync(folder, { recursive: true });
	writeFileSync(
		join(folder, "index.html"),
		`<html><body><div id="root" data-composition-id="main" data-start="0" data-width="${width}" data-height="${height}"></div></body></html>`,
	);
	return folder;
}

const band = (samples: number) => `--caption-zone=${captionZone(samples)}`;
const fields = (zone: string): Record<string, string | undefined> =>
	Object.fromEntries(zone.split(";").map((part) => part.split("=")));

describe("the safe zones", () => {
	test("the common rectangle is inside every platform", () => {
		expect(commonRect(MADE_UP)).toEqual([70, 50, 1000, 1860]);
	});

	test("the common rectangle collapses instead of inverting", () => {
		const [left, , right] = commonRect(
			zones({ a: [0, 0, 900, 0], b: [0, 0, 0, 900] }),
		);
		expect(left).toBe(900);
		expect(right).toBe(900);
	});

	test("only the canvas's 9:16 shape is portrait", () => {
		expect(isPortrait(1080, 1920, MADE_UP)).toBe(true);
		expect(isPortrait(720, 1280, MADE_UP)).toBe(true);
		expect(isPortrait(80, 142, MADE_UP)).toBe(true); // 142/80 is a rounded 16/9
		for (const [w, h] of [
			[1920, 1080],
			[1080, 1080],
			[1080, 1350],
			[1080, 2400],
			[0, 1920],
			[1080, 0],
		] as const)
			expect(isPortrait(w, h, MADE_UP)).toBe(false);
	});

	test("the real file names the three platforms and a portrait canvas", () => {
		const real = readSafeZones();
		expect(isPortrait(real.canvas.width, real.canvas.height, real)).toBe(true);
		expect(Object.keys(real.community.platforms)).toEqual([
			"youtube",
			"instagram",
			"tiktok",
		]);
	});
});

describe("the caption zone", () => {
	test("is a warning from the bottom of the common rectangle, written like Python's 6 significant digits", () => {
		expect(captionZone(2, MADE_UP)).toBe(
			"x0=0;y0=0.96875;x1=1;y1=1;severity=warning;seek=0.25,0.75",
		);
		const third = zones({ a: [0, 1280, 0, 0] });
		expect(fields(captionZone(1, third)).y0).toBe("0.333333");
		const real = readSafeZones();
		const zone = fields(captionZone(9));
		expect(Number(zone.y0) * real.canvas.height).toBeCloseTo(
			commonRect(real)[3],
			3,
		);
		expect([zone.x0, zone.x1, zone.y1, zone.severity]).toEqual([
			"0",
			"1",
			"1",
			"warning",
		]);
		// Without seek HyperFrames tests the band on the last frame alone, where most videos show no text.
		expect(zone.seek?.split(",")).toHaveLength(9);
	});

	/** roundTime of the pinned HyperFrames: Math.round(value * 1e3) / 1e3. */
	const roundedMs = (seconds: number) => Math.round(seconds * 1e3) / 1e3;

	// 8121d811e: the caption band adds no new sample at any of the generated sample counts.
	test("lands on the samples the check takes anyway", () => {
		for (let samples = 1; samples <= 25; samples++)
			for (const duration of [
				1, 24.133333333333333, 35.5, 61.03, 179.96666666666667,
			]) {
				// buildLayoutSampleTimes takes (index + 0.5) / count * duration; any other time would be one more sample
				const grid = new Set(
					Array.from({ length: samples }, (_, i) =>
						roundedMs(((i + 0.5) / samples) * duration),
					),
				);
				const seek = new Set(
					(fields(captionZone(samples, MADE_UP)).seek ?? "")
						.split(",")
						.map((f) => roundedMs(Number(f) * duration)),
				);
				expect([...seek].sort()).toEqual([...grid].sort());
			}
	});
});

describe("hf check gets the band", () => {
	test("on a 9:16 page, with a note for stderr so that --json stays parseable", () => {
		const folder = page(join(temp(), "hf"), 1080, 1920);
		const r = checkBand(["check", folder, "--json"], "/");
		expect(r.args).toEqual(["check", folder, "--json", band(HF_CHECK_SAMPLES)]);
		expect(r.note).toContain("safe-zones.json");
	});

	test("following the sample count", () => {
		const folder = page(join(temp(), "hf"), 1080, 1920);
		for (const given of [["--samples", "3"], ["--samples=3"]])
			expect(checkBand(["check", folder, ...given], "/").args.at(-1)).toBe(
				band(3),
			);
		expect(
			checkBand(["check", folder, "--samples", " 4x"], "/").args.at(-1),
		).toBe(band(4));
	});

	test("on the default grid where HyperFrames uses it", () => {
		const folder = page(join(temp(), "hf"), 1080, 1920);
		for (const given of [["--samples", "0"], ["--samples=many"], ["--samples"]])
			expect(checkBand(["check", folder, ...given], "/").args.at(-1)).toBe(
				band(HF_CHECK_SAMPLES),
			);
	});

	test("keeps the exact times the caller asked for with --at", () => {
		// A band's seek fractions would be sampled on top of --at: a v1 verifier saw 18 samples for 9 (#869).
		const folder = page(join(temp(), "hf"), 1080, 1920);
		for (const given of [["--at", "0.3,5.3,9.3"], ["--at=0.3,5.3,9.3"]]) {
			const args = ["check", folder, "--json", ...given];
			const r = checkBand(args, "/");
			expect(r.args).toEqual(args);
			expect(r.note).toContain("--at given");
		}
	});

	test("--at-transitions is not --at", () => {
		const folder = page(join(temp(), "hf"), 1080, 1920);
		expect(
			checkBand(["check", folder, "--at-transitions"], "/").args.at(-1),
		).toStartWith("--caption-zone=");
	});

	test("reads the page in the working directory, and a relative folder from it", () => {
		const root = temp();
		page(join(root, "hf"), 1080, 1920);
		expect(
			checkBand(["check", "--samples", "3"], join(root, "hf")).args.at(-1),
		).toBe(band(3));
		expect(checkBand(["check", "hf"], root).args.at(-1)).toBe(
			band(HF_CHECK_SAMPLES),
		);
	});

	test("leaves a landscape page, the caller's band, other commands and a missing page alone", () => {
		const root = temp();
		const landscape = page(join(root, "wide"), 1920, 1080);
		const folder = page(join(root, "hf"), 1080, 1920);
		for (const args of [
			["check", landscape],
			["check", folder, "--caption-zone=x0=0;y0=.8;x1=1;y1=1"],
			["check", folder, "--caption-zone", "x0=0;y0=.8;x1=1;y1=1"],
			["lint", folder],
			["check", root],
		])
			expect(checkBand(args, "/")).toEqual({ args });
	});
});

describe("hfArguments", () => {
	const runtime = readRuntime(HYPERFRAMES_RUNTIME);

	test("snapshot without its own --describe gets the runtime file's snapshot_args", () => {
		expect(hfArguments(["snapshot", "x"], runtime, "/").args).toEqual([
			"snapshot",
			"x",
			...runtime.snapshot_args,
		]);
		expect(runtime.snapshot_args).toEqual(["--describe", "false"]);
		expect(
			hfArguments(["snapshot", "x", "--describe", "true"], runtime, "/").args,
		).toEqual(["snapshot", "x", "--describe", "true"]);
	});

	test("other commands go as they are; check gets its band", () => {
		expect(hfArguments(["render", "clip"], runtime, "/")).toEqual({
			args: ["render", "clip"],
		});
		const folder = page(join(temp(), "hf"), 1080, 1920);
		expect(hfArguments(["check", folder], runtime, "/").args.at(-1)).toBe(
			band(HF_CHECK_SAMPLES),
		);
	});
});
