// #1998, #1482 (61cf23b7b). The editor and CLI persist the same native timeline and media for identical inserts.
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { entriesOf, segmentOfEntry } from "@fishcut/core/capcut/entries";
import {
	SYNTHETIC_MEDIA,
	syntheticDrafts,
} from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { PNG } from "pngjs";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { insertFiles } from "../src/features/edit/lib/commands.ts";
import type { ImportAnswer } from "../src/shared/api/daemon.ts";

function filesIn(draft: string) {
	return readdirSync(draft, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(draft, join(entry.parentPath, entry.name)))
		.sort();
}

/** One daemon, donor draft and media folder for the file; every draft below is its own copy of the donor. */
async function setUp() {
	const root = mkdtempSync("/tmp/fc-media-parity-");
	const media = join(root, "media");
	const donor = join(root, "donor");
	mkdirSync(media);
	for (const file of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, file), file);
	for (const [rel, contents] of Object.entries(syntheticDrafts())) {
		if (!rel.startsWith("synthetic-basic/")) continue;
		const file = join(donor, rel.slice("synthetic-basic/".length));
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, contents.replaceAll(SYNTHETIC_MEDIA, media));
	}
	// last: if anything above throws, there is no daemon for `afterAll` to lose
	const daemon = await startDaemon({ attach: false });
	return { root, media, donor, daemon };
}
let shared: ReturnType<typeof setUp> | undefined;
afterAll(async () => {
	const made = await shared;
	if (!made) return;
	await made.daemon.stop();
	rmSync(made.root, { recursive: true, force: true });
}, 20_000);

describe.skipIf(ffmpegMissing() !== undefined)("CapCut media imports", () => {
	test.each([
		{ encoding: "rgb", kind: "image", flag: "--photo", ext: "png" },
		{ encoding: "rgba", kind: "image", flag: "--photo", ext: "png" },
		{ encoding: "wav", kind: "audio", flag: "--audio", ext: "wav" },
		{ encoding: "vp9-opaque", kind: "video", flag: "--video", ext: "webm" },
		{ encoding: "vp9-alpha", kind: "video", flag: "--video", ext: "webm" },
	] as const)(
		"$encoding agrees byte for byte between the CLI and editor requests",
		async ({ encoding, kind, flag, ext }) => {
			shared ??= setUp();
			const { root, media, donor, daemon } = await shared;
			for (const sample of [1, 2]) {
				const file = join(media, `${encoding}-sample-${sample}.${ext}`);
				if (kind === "image") {
					const png = new PNG({ width: 13 * sample, height: 19 });
					for (let offset = 0; offset < png.data.length; offset += 4) {
						const alpha =
							encoding === "rgba" && sample === 2 ? (offset % 3) * 127 : 255;
						png.data.set([offset % 251, 45, 139, alpha], offset);
					}
					writeFileSync(
						file,
						PNG.sync.write(png, { colorType: encoding === "rgba" ? 6 : 2 }),
					);
				} else {
					const options =
						kind === "audio"
							? [
									`sine=frequency=${sample * 300}:sample_rate=8000:duration=${sample / 2}`,
								]
							: [
									`color=c=red@${encoding === "vp9-alpha" ? 0.5 : 1}:s=32x24:r=10:d=${sample / 2},format=${encoding === "vp9-alpha" ? "yuva420p" : "yuv420p"}`,
									"-c:v",
									"libvpx-vp9",
									"-pix_fmt",
									encoding === "vp9-alpha" ? "yuva420p" : "yuv420p",
									"-auto-alt-ref",
									"0",
								];
					const result = Bun.spawnSync([
						FFMPEG,
						"-v",
						"error",
						"-f",
						"lavfi",
						"-i",
						...options,
						file,
					]);
					expect(result.exitCode, result.stderr.toString()).toBe(0);
				}

				const cliDraft = join(
					root,
					`cli-${encoding}-${sample}`,
					"fishcut-test-parity",
				);
				const screenDraft = join(
					root,
					`screen-${encoding}-${sample}`,
					"fishcut-test-parity",
				);
				for (const draft of [cliDraft, screenDraft])
					cpSync(donor, draft, { recursive: true });
				const opened = (await daemon.socketJson("/api/capcut/draft-project", {
					method: "POST",
					body: JSON.stringify({
						draft: screenDraft,
						source: screenDraft,
						cache_roots: [],
					}),
				})) as { project: { id: string } };
				const path = `/api/projects/${opened.project.id}`;
				const { doc } = (await daemon.json(path)) as { doc: VideoDocument };
				const upload = (await daemon.json(
					`${path}/import?name=${encodeURIComponent(basename(file))}`,
					{
						method: "POST",
						headers: { "content-type": "application/octet-stream" },
						body: Bun.file(file),
					},
				)) as ImportAnswer;
				expect(upload.kind).toBe(kind);
				const duration = kind === "image" ? 3_000_000 : sample * 500_000;
				expect(upload.default_duration_us).toBe(duration);
				const at = sample * 10_000_000;
				const placement = insertFiles(doc, [upload], at);
				const command = placement.commands[0];
				if (
					placement.commands.length !== 1 ||
					command?.type !== "segment.insert"
				)
					throw Error("editor did not generate a single file insertion");
				const track = doc.tracks.find((t) =>
					kind === "audio" ? t.type === "audio" : t.main,
				);
				if (!track) throw Error("missing target track");
				const cli = Bun.spawn(
					[
						process.execPath,
						join(import.meta.dir, "../../cli/main.ts"),
						"capcut",
						"asset",
						"add",
						cliDraft,
						flag,
						file,
						"--copy",
						"--track",
						track.id,
						"--at",
						`${at / 1e6}s`,
						"--duration",
						`${duration / 1e6}s`,
						"--json",
					],
					{
						env: {
							...process.env,
							FISHCUT_SOCKET: daemon.socket,
							FISHCUT_DATA_DIR: dirname(daemon.socket),
							FISHCUT_KEEP_DAEMON: "1",
						},
						stdout: "pipe",
						stderr: "pipe",
					},
				);
				const [code, out, err] = await Promise.all([
					cli.exited,
					new Response(cli.stdout).text(),
					new Response(cli.stderr).text(),
				]);
				expect(code, err).toBe(0);
				expect(JSON.parse(out)).toMatchObject({
					changed: true,
					verified: true,
				});
				const relative = readDraftFolder(cliDraft).timelinePath;
				const expected = readFileSync(join(cliDraft, relative));
				const native = JSON.parse(expected.toString());
				const imported = entriesOf(
					native,
					kind === "audio" ? "audios" : "videos",
				).filter((e) => String(e.path).includes(`sample-${sample}`));
				expect(imported).toHaveLength(1);
				const entry = imported[0];
				const placed = segmentOfEntry(native, entry?.id);
				if (typeof entry?.id !== "string" || typeof placed?.id !== "string")
					throw Error("missing CLI asset or segment identity");
				expect(placed.target_timerange).toMatchObject({
					duration,
				});
				// Request IDs are caller-allocated. Supply the same IDs to both writers so the complete timeline is comparable without normalization.
				const params = command.params;
				const asset = params.asset;
				if (!asset || typeof asset !== "object" || Array.isArray(asset))
					throw Error("expected an inline imported asset");
				const answer = (await daemon.json(`${path}/apply`, {
					method: "POST",
					body: JSON.stringify({
						commands: [
							{
								...command,
								params: {
									...params,
									id: placed.id,
									asset: { ...asset, id: entry.id },
								},
							},
						],
						label: "가져오기",
					}),
				})) as { ok: boolean };
				expect(answer.ok).toBe(true);
				const files = filesIn(cliDraft);
				const expectedAlpha = encoding === "rgba" || encoding === "vp9-alpha";
				const cliProject = (await daemon.socketJson(
					"/api/capcut/draft-project",
					{
						method: "POST",
						body: JSON.stringify({ draft: cliDraft, source: cliDraft }),
					},
				)) as { project: { id: string }; started: boolean };
				expect(cliProject.started).toBe(false);
				for (const project of [opened.project, cliProject.project]) {
					const live = (await daemon.json(`/api/projects/${project.id}`)) as {
						doc: VideoDocument;
					};
					const liveAsset = live.doc.assets.find((a) => a.id === entry.id);
					if (!liveAsset)
						throw Error("inserted asset missing from the open project");
					expect(
						liveAsset.props.has_alpha ?? false,
						`${encoding} ${sample} ${project.id}`,
					).toBe(expectedAlpha);
				}
				if (kind === "video") {
					const pixels = Bun.spawnSync([
						FFMPEG,
						"-v",
						"error",
						"-c:v",
						"libvpx-vp9",
						"-i",
						file,
						"-frames:v",
						"1",
						"-f",
						"rawvideo",
						"-pix_fmt",
						"rgba",
						"-",
					]);
					expect(pixels.exitCode, pixels.stderr.toString()).toBe(0);
					expect(pixels.stdout.length).toBe(32 * 24 * 4);
					const alpha = Array.from(pixels.stdout).filter((_, i) => i % 4 === 3);
					expect(new Set(alpha)).toEqual(new Set([expectedAlpha ? 127 : 255]));
				}
				// For video, ffprobe can recover alpha from the file itself. PNGs retain the fact in Fishcut's namespace.
				expect(files.includes("fishcut.json")).toBe(encoding === "rgba");
				if (encoding === "rgba") {
					for (const dir of [screenDraft, cliDraft]) {
						const props = JSON.parse(
							readFileSync(join(dir, "fishcut.json"), "utf8"),
						).assets[entry.id].props;
						expect(props.has_alpha).toBe(true);
					}
				}
				expect(filesIn(screenDraft)).toEqual(files);
				for (const name of files) {
					const left = readFileSync(join(cliDraft, name));
					const right = readFileSync(join(screenDraft, name));
					expect(right.equals(left), `${kind} ${sample}: ${name}`).toBe(true);
				}
				expect(
					readFileSync(join(cliDraft, "draft_info.json")).equals(expected),
				).toBe(true);
				const copies = files.filter((name) =>
					name.startsWith("Resources/fishcut-media/"),
				);
				expect(copies).toHaveLength(1);
				expect(readFileSync(join(cliDraft, copies[0] as string))).toEqual(
					readFileSync(file),
				);
			}
		},
		60_000,
	);
});
