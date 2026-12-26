// A small real project for the web e2e tests: a 540x960, 30fps, 2 s document with one H.264 clip over the whole
// canvas (the compositor bench's clip-a: testsrc2, every frame differs, no B-frames) and a Korean caption on a
// second track from 1.0 s. The clip is copied into the project folder and pinned by its sha256, the way the
// daemon's own jobs write assets (locator root `project`).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { frameStartUs } from "@fishcut/core/planner";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
export const CLIP_SOURCE = join(
	REPO_ROOT,
	"scripts/proof/bench/compositor/fixtures/clip-a.mp4",
);

export const FIXTURE = {
	width: 540,
	height: 960,
	fps: { num: 30, den: 1 },
	frames: 60,
	clip: "media/clip-a.mp4",
	captionFrom: 30,
	caption: "미리보기 재생과 탐색 시험",
};

export function fixtureDocument(sha256: string, bytes: number): VideoDocument {
	const kinds = createDefaultKinds();
	const F = FIXTURE;
	const end = frameStartUs(F.frames, F.fps);
	const captionAt = frameStartUs(F.captionFrom, F.fps);
	return {
		...createDocument({
			name: "web e2e fixture",
			id: "0b9d7c1e-3f2a-4c5d-8e6f-7a8b9c0d1e2f",
			canvas: { width: F.width, height: F.height, fps: F.fps },
		}),
		assets: [
			createAsset(kinds, {
				id: "clip",
				kind: "video",
				name: "clip-a.mp4",
				source: { root: "project", path: F.clip, sha256, bytes },
				props: {
					duration_us: end,
					width: 540,
					height: 960,
					has_audio: false,
				},
			}),
			createAsset(kinds, {
				id: "caption",
				kind: "text",
				props: {
					text: F.caption,
					font_family: "Pretendard",
					font_weight: 600,
					font_size: 44,
					color: "#ffffff",
					align: "center",
					max_width: 0.8,
				},
			}),
		],
		tracks: [
			createTrack({
				id: "trk-video",
				type: "visual",
				name: "영상",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "seg-clip",
						kind: "video",
						asset_id: "clip",
						at_us: 0,
						duration_us: end,
						source: { in_us: 0, out_us: end },
						props: {},
					}),
				],
			}),
			createTrack({
				id: "trk-caption",
				type: "visual",
				name: "자막",
				layer: 1,
				segments: [
					createSegment(kinds, {
						id: "seg-caption",
						kind: "text",
						asset_id: "caption",
						at_us: captionAt,
						duration_us: end - captionAt,
						props: { y: 0.7 },
					}),
				],
			}),
		],
	};
}

/** Writes the fixture project into `dir` (created) and returns its document. */
export function writeFixtureProject(dir: string): VideoDocument {
	mkdirSync(join(dir, "media"), { recursive: true });
	const clip = join(dir, FIXTURE.clip);
	copyFileSync(CLIP_SOURCE, clip);
	const bytes = readFileSync(clip);
	const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
	const doc = fixtureDocument(sha, bytes.length);
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return doc;
}
