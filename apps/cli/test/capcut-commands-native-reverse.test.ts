import "./capcut-edit-env.ts";
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { primaryEntry } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, FFPROBE, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-native-reverse-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (line) => out.push(line),
		err: (line) => err.push(line),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

function encode(...args: string[]) {
	const r = spawnSync(FFMPEG, ["-v", "error", ...args], { encoding: "utf8" });
	if (r.status !== 0) throw new Error(r.stderr);
}

test.skipIf(ffmpegMissing() !== undefined)(
	"stage a full reverse cache and mirror the range [feature: reverse]",
	async () => {
		const forward = join(temp, "forward.mp4");
		const reversed = join(temp, "reversed.mp4");
		encode(
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=160x90:r=30:d=8",
			"-an",
			"-c:v",
			"libx264",
			forward,
		);
		encode("-i", forward, "-vf", "reverse", "-an", "-c:v", "libx264", reversed);
		const src = join(temp, "native-draft");
		mkdirSync(src);
		const raw = syntheticDrafts()["synthetic-basic/draft_info.json"];
		if (!raw) throw new Error("no synthetic fixture");
		const info = JSON.parse(raw);
		const segment = info.tracks[0].segments[0];
		const entry = primaryEntry(info, segment, "videos");
		if (!entry) throw new Error("synthetic video entry is missing");
		Object.assign(entry, {
			path: forward,
			has_audio: false,
			width: 160,
			height: 90,
		});
		segment.source_timerange = {
			start: 1_000_000,
			duration: segment.target_timerange.duration,
		};
		writeFileSync(join(src, "draft_info.json"), JSON.stringify(info));
		const out = join(temp, "edited-live-shape");
		const result = await cli([
			"segment",
			"reverse",
			src,
			"--segment",
			segment.id,
			"--file",
			reversed,
			"--out",
			out,
		]);
		expect(result).toMatchObject({ code: 0 });
		const saved = JSON.parse(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		);
		const edited = saved.tracks[0].segments[0];
		const video = primaryEntry(saved, edited, "videos");
		if (!video || typeof video.reverse_path !== "string")
			throw new Error("edited video entry has no reverse path");
		expect(edited).toMatchObject({
			reverse: true,
			source_timerange: {
				start: 8_000_000 - 1_000_000 - segment.target_timerange.duration,
				duration: segment.target_timerange.duration,
			},
		});
		expect(video.path).toBe(forward);
		expect(video.reverse_path).toMatch(
			/^##_draftpath_placeholder_[A-F0-9-]+_##\/Resources\/fishcut-media\//,
		);
		const path = video.reverse_path.split("_##/").at(-1) ?? "";
		expect(readFileSync(join(out, path))).toEqual(readFileSync(reversed));
		const project = join(temp, "imported");
		expect((await cli(["import", out, "--out", project])).code).toBe(0);
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		const drawn = doc.tracks[0].segments[0];
		const asset = doc.assets.find(
			(item: { id: string }) => item.id === drawn.asset_id,
		);
		expect(drawn.source.in_us).toBe(edited.source_timerange.start);
		expect(readFileSync(join(project, asset.source.path))).toEqual(
			readFileSync(reversed),
		);
		const generated = join(temp, "auto-reverse");
		const automatic = await cli([
			"segment",
			"reverse",
			src,
			"--segment",
			segment.id,
			"--out",
			generated,
		]);
		expect(automatic).toMatchObject({ code: 0 });
		const auto = JSON.parse(
			readFileSync(join(generated, "draft_info.json"), "utf8"),
		);
		const autoSegment = auto.tracks[0].segments[0];
		expect(autoSegment.source_timerange).toEqual(edited.source_timerange);
		const autoAsset = primaryEntry(auto, autoSegment, "videos");
		if (typeof autoAsset?.reverse_path !== "string")
			throw new Error("generated video entry has no reverse path");
		const autoPath = join(
			generated,
			autoAsset.reverse_path.split("_##/").at(-1) ?? "",
		);
		const metric = spawnSync(
			FFMPEG,
			[
				"-hide_banner",
				"-i",
				autoPath,
				"-i",
				reversed,
				"-lavfi",
				"ssim",
				"-f",
				"null",
				"-",
			],
			{ encoding: "utf8" },
		);
		expect(metric.status).toBe(0);
		expect(
			Number(/SSIM .* All:([\d.]+)/.exec(metric.stderr)?.[1]),
		).toBeGreaterThan(0.98);
		expect(readFileSync(join(src, "draft_info.json"), "utf8")).toBe(
			JSON.stringify(info),
		);
	},
	12_000,
);

test.skipIf(ffmpegMissing() !== undefined)(
	"a source stored sideways with a display matrix is reversed at its shown size (#1882)",
	async () => {
		const plain = join(temp, "stored-landscape.mp4");
		const turned = join(temp, "stored-landscape-turned.mp4");
		encode(
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=160x90:r=30:d=8",
			"-an",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			plain,
		);
		// ffmpeg's display_rotation counts counterclockwise: the picture is stored 160x90 and shown 90x160
		encode("-display_rotation", "90", "-i", plain, "-c", "copy", turned);
		const src = join(temp, "turned-draft");
		mkdirSync(src);
		const raw = syntheticDrafts()["synthetic-basic/draft_info.json"];
		if (!raw) throw new Error("no synthetic fixture");
		const info = JSON.parse(raw);
		const segment = info.tracks[0].segments[0];
		const entry = primaryEntry(info, segment, "videos");
		if (!entry) throw new Error("synthetic video entry is missing");
		// the size CapCut records for the file: the shown one
		Object.assign(entry, {
			path: turned,
			has_audio: false,
			width: 90,
			height: 160,
		});
		segment.source_timerange = {
			start: 1_000_000,
			duration: segment.target_timerange.duration,
		};
		writeFileSync(join(src, "draft_info.json"), JSON.stringify(info));
		const out = join(temp, "turned-reversed");
		const result = await cli([
			"segment",
			"reverse",
			src,
			"--segment",
			segment.id,
			"--out",
			out,
		]);
		expect(result).toMatchObject({ code: 0, err: "" });
		const saved = JSON.parse(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		);
		const video = primaryEntry(saved, saved.tracks[0].segments[0], "videos");
		if (typeof video?.reverse_path !== "string")
			throw new Error("generated video entry has no reverse path");
		expect(video).toMatchObject({ width: 90, height: 160 });
		// the reverse file is the picture as shown, 90x160 (ffmpeg turned it while decoding)
		const probe = spawnSync(
			FFPROBE,
			[
				"-v",
				"error",
				"-select_streams",
				"v",
				"-show_entries",
				"stream=width,height",
				"-of",
				"csv=p=0",
				join(out, video.reverse_path.split("_##/").at(-1) ?? ""),
			],
			{ encoding: "utf8" },
		);
		expect(probe.stdout.trim()).toBe("90,160");
	},
	12_000,
);
