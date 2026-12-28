// A real 10.7s H.264 source and a matching separate PCM sound track, made
// only from the repository's clay illustration and a synthetic tone.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { REPO_ROOT } from "./fixture-project.ts";

export function writeTimelineWorkspaceFixture(dir: string) {
	const media = join(dir, "media");
	mkdirSync(media, { recursive: true });
	const duration = 10_700_000;
	const video = "afternoon.mp4",
		audio = "afternoon.wav";
	const encoded = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-loop",
		"1",
		"-framerate",
		"30",
		"-i",
		join(REPO_ROOT, "packages/core/templates/image-styles/clay.webp"),
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=220:sample_rate=16000",
		"-map",
		"0:v",
		"-t",
		"10.7",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-movflags",
		"+faststart",
		join(media, video),
		"-map",
		"1:a",
		"-t",
		"10.7",
		"-c:a",
		"pcm_s16le",
		join(media, audio),
	]);
	if (encoded.exitCode !== 0)
		throw new Error(
			`Could not encode timeline fixture: ${encoded.stderr.toString()}`,
		);
	const source = (name: string) => {
		const bytes = readFileSync(join(media, name));
		return {
			root: "project" as const,
			path: `media/${name}`,
			bytes: bytes.length,
			sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
		};
	};
	const kinds = createDefaultKinds();
	const doc = {
		...createDocument({
			id: "4dfbee40-fc88-46ed-8c92-9c699c2e8548",
			name: "작업실의 오후",
			canvas: { width: 540, height: 960, fps: { num: 30, den: 1 } },
		}),
		assets: [
			createAsset(kinds, {
				id: "scene",
				kind: "video",
				name: "작업실 풍경.mp4",
				source: source(video),
				props: {
					duration_us: duration,
					width: 360,
					height: 300,
					has_audio: false,
				},
			}),
			createAsset(kinds, {
				id: "tone",
				kind: "audio",
				name: "배경음.wav",
				source: source(audio),
				props: { duration_us: duration, sample_rate: 16000, channels: 1 },
			}),
		],
		tracks: [
			createTrack({
				id: "picture",
				type: "visual",
				// Imported timelines can name the picture track "main" without opting into Fishcut's magnet behavior.
				name: "main",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "cut-1",
						kind: "video",
						asset_id: "scene",
						at_us: 0,
						duration_us: 4_000_000,
						source: { in_us: 0, out_us: 4_000_000 },
					}),
					createSegment(kinds, {
						id: "cut-2",
						kind: "video",
						asset_id: "scene",
						at_us: 4_000_000,
						duration_us: 6_700_000,
						source: { in_us: 4_000_000, out_us: duration },
					}),
				],
			}),
			createTrack({
				id: "sound",
				type: "audio",
				name: "배경음",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "score",
						kind: "audio",
						asset_id: "tone",
						at_us: 0,
						duration_us: duration,
						source: { in_us: 0, out_us: duration },
					}),
				],
			}),
		],
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return doc;
}
