// A new project from each template of #1040 with the CLI only: the post-app frame with the tips script style and the
// letterbox frame with fact-narration, post-story and twist-tale. `templates list` names them, `create --frame`
// applies the frame (post-app also places its banner: bars, body and post meta line, the whole video), the title and
// subtitles follow the frame's data, and `style check --style` judges with the style's own numbers.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { findFrame, findStyle } from "@fishcut/core/templates";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = tempDir("fc-tpl.");
	daemon = await startDaemon(root);
});
afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const PAIRS: { style: string; frame: string; title: string[] }[] = [
	{ style: "tips", frame: "post-app", title: ["AI 도구 쓰는 팁 세 가지"] },
	{
		style: "fact-narration",
		frame: "letterbox",
		title: ["바다 위의", "작은 등대 이야기"],
	},
	{
		style: "post-story",
		frame: "letterbox",
		title: ["퇴근길 지하철에서", "생긴 일"],
	},
	{
		style: "twist-tale",
		frame: "letterbox",
		title: ["어제 있었던", "황당한 일"],
	},
];

describe("templates of #1040 through the CLI", () => {
	test("templates list names the post-app frame and the four script styles with their frames", async () => {
		const r = await cli(daemon.dataDir, ["templates", "list", "--json"]);
		expect(r.code).toBe(0);
		expect(r.json.frames.map((f: { id: string }) => f.id)).toContain(
			"post-app",
		);
		for (const p of PAIRS)
			expect(
				r.json.styles.find((s: { id: string }) => s.id === p.style),
			).toMatchObject({ frames: [p.frame] });
	});

	for (const p of PAIRS)
		test(`create --frame ${p.frame}, title and subtitles for ${p.style}, style check uses its numbers`, async () => {
			const project = join(root, p.style);
			const made = await cli(daemon.dataDir, [
				"create",
				project,
				"--frame",
				p.frame,
				"--json",
			]);
			expect(made.code).toBe(0);
			expect(made.json.frame).toBe(p.frame);
			const lines = [
				p.title.join(" "),
				"둘째 줄은 말을 이어 갑니다",
				"셋째 줄로 끝냅니다",
			].map((text, i) => ({ id: `l${i + 1}`, text }));
			const applied = await cli(daemon.dataDir, [
				"--project",
				project,
				"apply",
				"--json",
				JSON.stringify([
					{ type: "script.set", params: { lines } },
					{
						type: "frame.set_title",
						params: { frame: p.frame, style: p.style, lines: p.title },
					},
					{
						type: "subtitles.build",
						params: { frame: p.frame, style: p.style },
					},
				]),
			]);
			expect(applied.code).toBe(0);
			const shown = await cli(daemon.dataDir, [
				"--project",
				project,
				"show",
				"--doc",
				"--json",
			]);
			const doc = shown.json.doc as VideoDocument;
			const frame = findFrame(p.frame);
			if (!frame) throw new Error(`${p.frame} missing`);
			for (const t of frame.tracks)
				expect(doc.tracks.map((x) => x.id)).toContain(t.id);
			const ends = doc.tracks
				.flatMap((t) => t.segments)
				.map((s) => s.at_us + s.duration_us);
			const end = Math.max(...ends);
			// banner pieces and title lines run the whole video
			for (const t of frame.tracks.filter(
				(t) => t.role === "banner" || t.role === "title",
			)) {
				const seg = doc.tracks.find((x) => x.id === t.id)?.segments[0];
				expect(seg?.at_us).toBe(0);
				expect(seg?.duration_us).toBe(end);
			}
			expect((frame.banner ?? []).length).toBe(p.frame === "post-app" ? 7 : 0);
			expect(
				doc.tracks.find((t) => t.id === "trk_subtitle")?.segments.length,
			).toBeGreaterThan(0);

			const check = await cli(daemon.dataDir, [
				"--project",
				project,
				"style",
				"check",
				"--style",
				p.style,
				"--json",
			]);
			const report = check.json.report;
			expect(report.style).toBe(p.style);
			expect(report.frame).toBe(p.frame);
			const style = findStyle(p.style);
			if (!style) throw new Error(`${p.style} missing`);
			const byId = (id: string) =>
				report.checks.find((c: { id: string }) => c.id === id);
			expect(byId("title_first").ok).toBe(true);
			expect(byId("duration").limit).toContain(
				`${(style.numeric.duration_us.min / 1e6).toFixed(2)}초`,
			);
			expect(byId("card") !== undefined).toBe(frame.card !== undefined);
			// no narration yet: the narration check fails, so the report does too
			expect(byId("narration").ok).toBe(false);
			expect(check.code).toBe(1);
		}, 60_000);
});
