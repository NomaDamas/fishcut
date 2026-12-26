// #1305: the sound of a ProRes (picture-copy) video is served from the original, never from the sound-less picture
// copy; a file over the sound limit becomes a lossless FLAC of its audio.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import { soundFile } from "../src/derived-media.ts";

const root = mkdtempSync(join("/tmp", "fc-snd."));
const projectDir = join(root, "project");
const mov = join(projectDir, "media/pr.mov");
let daemon: Daemon;
let token = "";
let docId = "";

function sh(args: string[]): Uint8Array {
	const r = Bun.spawnSync(args);
	if (r.exitCode !== 0) throw new Error(`${args.join(" ")}: ${r.stderr}`);
	return r.stdout;
}
const streams = (file: string) =>
	new TextDecoder()
		.decode(
			sh([
				FFPROBE,
				"-v",
				"error",
				"-show_entries",
				"stream=codec_type",
				"-of",
				"csv=p=0",
				file,
			]),
		)
		.trim()
		.split("\n");

beforeAll(async () => {
	mkdirSync(join(projectDir, "media"), { recursive: true });
	sh([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=0x336699:s=96x64:d=1:r=10,format=yuv422p10le",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=1",
		"-c:v",
		"prores_ks",
		"-c:a",
		"pcm_s16le",
		mov,
	]);
	const kinds = createDefaultKinds();
	const sha256 = new Bun.CryptoHasher("sha256")
		.update(readFileSync(mov))
		.digest("hex");
	const doc = {
		...createDocument({
			name: "snd",
			canvas: { width: 96, height: 64, fps: { num: 10, den: 1 } },
		}),
		assets: [
			createAsset(kinds, {
				id: "pr",
				kind: "video",
				source: { root: "project", path: "media/pr.mov", sha256 },
				props: {
					width: 96,
					height: 64,
					duration_us: 1_000_000,
					has_audio: true,
				},
			}),
		],
		tracks: [
			createTrack({
				id: "t",
				type: "visual",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "s",
						kind: "video",
						asset_id: "pr",
						at_us: 0,
						duration_us: 1_000_000,
					}),
				],
			}),
		],
	};
	docId = doc.id;
	writeFileSync(join(projectDir, "document.json"), serializeDocument(doc));
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: join(root, "web"),
		gitSha: "test",
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
	const opened = await fetch(`${daemon.url}/api/projects/open`, {
		method: "POST",
		headers: { authorization: `Bearer ${token}` },
		body: JSON.stringify({ path: projectDir }),
	});
	expect(opened.status).toBe(200);
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

const get = (q: string) =>
	fetch(`${daemon.url}/api/projects/${docId}/media/pr${q}`, {
		headers: { authorization: `Bearer ${token}` },
	});

describe("the sound of a picture-copy video", () => {
	// 402d12376 (#1305): the sound route preserves the original audio even after any number of requests for the derived picture.
	test("picture and sound requests for the same clip stay independent of their order", async () => {
		const original = readFileSync(mov);
		for (const mask of [0b101, 0b011, 0b110]) {
			for (let i = 0; i < 3; i++) {
				const sound = (mask & (1 << i)) !== 0;
				const response = await get(sound ? "?sound=1" : "");
				expect(response.status).toBe(200);
				const bytes = Buffer.from(await response.arrayBuffer());
				expect(bytes.equals(original)).toBe(sound);
			}
		}
	});
	test("the picture request is the sound-less copy, the ?sound=1 request is the original with its audio", async () => {
		const picture = join(root, "picture.mp4");
		writeFileSync(picture, new Uint8Array(await (await get("")).arrayBuffer()));
		expect(streams(picture)).toEqual(["video"]);
		const sound = await get("?sound=1");
		expect(sound.status).toBe(200);
		expect(new Uint8Array(await sound.arrayBuffer())).toEqual(
			new Uint8Array(readFileSync(mov)),
		);
	}, 60_000);

	test("a file over the sound limit becomes a lossless FLAC of its audio, made once", async () => {
		const dir = join(root, "sound-cache");
		const flac = await soundFile(mov, dir, 1);
		expect(flac.endsWith(".flac")).toBe(true);
		expect(streams(flac)).toEqual(["audio"]);
		expect(await soundFile(mov, dir, 1)).toBe(flac);
		const decode = (f: string) =>
			sh([FFMPEG, "-v", "error", "-i", f, "-map", "0:a:0", "-f", "s16le", "-"]);
		expect(decode(flac)).toEqual(decode(mov));
		expect(await soundFile(mov, dir, 10_000_000)).toBe(mov);
	}, 60_000);
});
