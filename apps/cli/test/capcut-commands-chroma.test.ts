// `capcut chroma set` writes the CapCut chroma entry and round-trips the core key fields.
// The entry shape follows CapCut's plain-draft model and preserves shadow/spill fields the core does not edit.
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

const temp = mkdtempSync(join(tmpdir(), "capcut-chroma-cli-test-"));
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
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

const info = (dir: string) =>
	JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8")) as {
		tracks: { segments: { id: string }[] }[];
	};

const entries = (dir: string, id: string) =>
	entriesOfSegment(
		readFileSync(join(dir, "draft_info.json"), "utf8"),
		id,
		"chromas",
	);

test("writes and round-trips a chroma key [feature: chroma]", async () => {
	const clip = join(temp, "clip.mp4");
	const made = spawnSync(FFMPEG, [
		"-y",
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=c=green:s=160x90:r=30:d=1",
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

	const out = join(temp, "chroma-out");
	const written = await cli([
		"chroma",
		"set",
		source,
		"--segment",
		id,
		"--color",
		"#00ff00",
		"--intensity",
		"80%",
		"--edge",
		"0.25",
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
	const draft = info(out);
	const rawSegment = draft.tracks
		.flatMap((track) => track.segments)
		.find((item) => item.id === id);
	const entry = entries(out, id)[0];
	expect(rawSegment).toBeDefined();
	expect(entry).toMatchObject({
		color: "#00FF00FF",
		intensity_value: 0.8,
		edge_smooth_value: 0.25,
		shadow_value: 0,
		spill_value: 0,
		type: "chroma",
		version: "v2",
	});
	const imported = draftToDocument(readDraftFolder(out), {
		media: ({ path }) => ({ rel: path, sha256: "a".repeat(64) }),
	}).doc;
	const segment = imported.tracks
		.flatMap((track) => track.segments)
		.find((item) => item.id === id);
	expect(segment?.props).toMatchObject({
		chroma_color: "#00FF00",
		chroma_strength: 0.8,
		chroma_edge: 0.25,
	});

	const off = join(temp, "chroma-off");
	const removed = await cli([
		"chroma",
		"set",
		out,
		"--segment",
		id,
		"--off",
		"--out",
		off,
	]);
	expect(removed.code).toBe(0);
	const offDraft = info(off);
	const offSegment = offDraft.tracks
		.flatMap((track) => track.segments)
		.find((item) => item.id === id);
	expect(offSegment).toBeDefined();
	expect(entries(off, id)).toHaveLength(0);
});
