// `capcut adjust wheels` writes CapCut primary/log wheel entries and round-trips them.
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
import { draftToDocument } from "@fishcut/core/capcut/document";
import { entriesOfSegment } from "@fishcut/core/capcut/draft-entries";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-wheels-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (text) => out.push(text),
		err: (text) => err.push(text),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

const info = (dir: string) =>
	JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8")) as {
		tracks: { segments: { id: string }[] }[];
	};

test("writes and round-trips color wheels [feature: color-wheels]", async () => {
	const clip = join(temp, "clip.mp4");
	const made = spawnSync(FFMPEG, [
		"-y",
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=c=blue:s=160x90:r=30:d=1",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		clip,
	]);
	expect(made.status).toBe(0);
	const source = join(temp, "with-clip");
	const added = await cli([
		"asset",
		"add",
		basic,
		"--video",
		clip,
		"--at",
		"0s",
		"--out",
		source,
	]);
	expect(added.code).toBe(0);
	const shown = JSON.parse((await cli(["show", source, "--json"])).out) as {
		tracks: { segments: { id: string; kind: string }[] }[];
	};
	const segmentId = shown.tracks
		.flatMap((track) => track.segments)
		.find((item) => item.kind === "video")?.id;
	expect(segmentId).toBeString();
	const id = segmentId as string;

	const out = join(temp, "wheels-out");
	const written = await cli([
		"adjust",
		"wheels",
		source,
		"--segment",
		id,
		"--set",
		"wheel_gain_g=0.25",
		"--set",
		"log_shadow_b=-0.1",
		"--set",
		"log_range_up=0.8",
		"--out",
		out,
		"--json",
	]);
	expect(written.code).toBe(0);
	expect(written.err).toBe("");
	expect(JSON.parse(written.out)).toMatchObject({
		changed: true,
		verified: true,
	});
	const primary = entriesOfSegment(
		readFileSync(join(out, "draft_info.json"), "utf8"),
		id,
		"primary_color_wheels",
	)[0];
	const log = entriesOfSegment(
		readFileSync(join(out, "draft_info.json"), "utf8"),
		id,
		"log_color_wheels",
	)[0];
	expect(primary).toMatchObject({
		type: "primary_color_wheels",
		gain: { green: 0.25 },
	});
	expect(log).toMatchObject({
		type: "log_color_wheels",
		shadow: { blue: -0.1 },
		log_range_up: 0.8,
	});
	const imported = draftToDocument(readDraftFolder(out), {
		media: ({ path }) => ({ rel: path, sha256: "a".repeat(64) }),
	}).doc;
	const segment = imported.tracks
		.flatMap((track) => track.segments)
		.find((item) => item.id === id);
	expect(segment?.props).toMatchObject({
		wheel_gain_g: 0.25,
		log_shadow_b: -0.1,
		log_range_up: 0.8,
	});

	const off = join(temp, "wheels-off");
	const removed = await cli([
		"adjust",
		"wheels",
		out,
		"--segment",
		id,
		"--off",
		"--out",
		off,
	]);
	expect(removed.code).toBe(0);
	expect(
		entriesOfSegment(
			readFileSync(join(off, "draft_info.json"), "utf8"),
			id,
			"primary_color_wheels",
		).length,
	).toBe(0);
	expect(
		entriesOfSegment(
			readFileSync(join(off, "draft_info.json"), "utf8"),
			id,
			"log_color_wheels",
		).length,
	).toBe(0);
	expect(info(off).tracks.flatMap((track) => track.segments)).toHaveLength(
		info(out).tracks.flatMap((track) => track.segments).length,
	);

	const bad = await cli([
		"adjust",
		"wheels",
		source,
		"--segment",
		id,
		"--set",
		"wheel_gain_q=0.5",
		"--out",
		join(temp, "bad-wheels"),
	]);
	expect(bad.code).not.toBe(0);
	expect(bad.err).toContain("is not a wheel value");
});
