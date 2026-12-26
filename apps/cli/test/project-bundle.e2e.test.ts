// Project bundles (#673) and language versions (#682) through the real daemons and the CLI, each daemon with its own
// temporary data folder and projects folder (never ~/.fishcut or ~/Movies/Fishcut).
//   bundle   export -> import in another data folder gives the same document hash and the same file bytes; a
//            library sound and a file gone at export are reported by sha256 and never swapped; a daemon whose
//            library has the same bytes takes the sound back; refused inputs leave no folder behind.
//   version  the Korean dev-demo fixture (scripts/proof/fixtures/dev-demo/build.sh, fake speech) -> create --from
//            --lang en -> translated script and titles -> narration (fake, language from the document) -> align
//            (bound segments follow the new words) -> subtitles -> mp4 export; its bundle opens in another data
//            folder with the same hash and exports an mp4 of the same length. The mp4 parts need the Electron
//            binary (apps/server/src/export/electron.ts): without it they warn and skip, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { hashDocument, type VideoDocument } from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	cleanup,
	REPO,
	type RunningDaemon,
	cli as runCli,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let electron = true;
try {
	findElectron();
} catch (e) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	console.warn(`project bundle mp4 parts skipped: ${(e as Error).message}`);
}

// The suite owns the daemons and their injected providers and libraries. Always use those running fixtures.
const cli = (dataDir: string, args: string[]) =>
	runCli(dataDir, ["--no-start", ...args]);

const FAKE = join(REPO, "packages/core/providers/test/fake-speech.ts");
const BUILD = join(REPO, "scripts/proof/fixtures/dev-demo/build.sh");
const sha256 = (bytes: Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

let root: string;
/** Where projects are made and bundles exported. */
let a: RunningDaemon;
/** Another data folder: imports, no shared library. */
let b: RunningDaemon;
/** A third data folder whose shared library has the chime. */
let c: RunningDaemon;
let library: string;

function ffmpeg(args: string[]): void {
	const r = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		...args,
	]);
	if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

beforeAll(async () => {
	// the daemon answers real paths (/tmp is /private/tmp on macOS)
	root = realpathSync(tempDir("fc-bundle."));
	// a packages/core/library/audio folder with sfx_026 (library.ts: index paths are relative to the folder that holds audio/)
	library = join(root, "lib/audio");
	mkdirSync(join(library, "sfx"), { recursive: true });
	ffmpeg([
		"-f",
		"lavfi",
		"-i",
		"sine=f=880:d=0.5:sample_rate=48000",
		join(library, "sfx/chime.wav"),
	]);
	writeFileSync(
		join(library, "index.jsonl"),
		`${JSON.stringify({ id: "sfx_026", kind: "sfx", name: "chime", path: "audio/sfx/chime.wav" })}\n`,
	);
	const empty = join(root, "no-library/audio");
	mkdirSync(empty, { recursive: true });
	const env = { FISHCUT_PROVIDER_MODULES: FAKE };
	[a, b, c] = await Promise.all([
		startDaemon(join(root, "a"), { ...env, FISHCUT_LIBRARY_AUDIO_DIR: empty }),
		startDaemon(join(root, "b"), { ...env, FISHCUT_LIBRARY_AUDIO_DIR: empty }),
		startDaemon(join(root, "c"), {
			...env,
			FISHCUT_LIBRARY_AUDIO_DIR: library,
		}),
	]);
});

afterAll(async () => {
	await Promise.all([a?.stop(), b?.stop(), c?.stop()]);
	cleanup(root);
});

async function doc(
	daemon: RunningDaemon,
	project: string,
): Promise<VideoDocument> {
	const r = await cli(daemon.dataDir, [
		"--project",
		project,
		"show",
		"--doc",
		"--json",
	]);
	expect(r.code).toBe(0);
	return r.json.doc as VideoDocument;
}

async function apply(
	daemon: RunningDaemon,
	project: string,
	commands: unknown[],
	label = "시험",
) {
	const r = await cli(daemon.dataDir, [
		"--project",
		project,
		"apply",
		"--label",
		label,
		"--json",
		JSON.stringify(commands),
	]);
	if (r.code !== 0) throw new Error(r.stdout + r.stderr);
	return r.json;
}

function ffprobeDuration(file: string): number {
	const r = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-show_entries",
		"format=duration",
		"-of",
		"csv=p=0",
		file,
	]);
	return Number(r.stdout.toString().trim());
}

// covers(command): project-bundle
describe("project bundle (#673)", () => {
	// V1 72dc6e62e and a497da407: a saved document and its files remain the same project across folder changes.
	test("moving projects with generated relative audio paths preserves identities and media bytes", async () => {
		const bytes = readFileSync(join(library, "sfx/chime.wav"));
		const hash = sha256(bytes);
		for (const [i, name] of [
			"voice.wav",
			"목소리 1.wav",
			"my.take.2.wav",
		].entries()) {
			const source = join(root, "a", `portable-${i}`);
			const target = join(root, "b", `renamed-${i}`);
			expect((await cli(a.dataDir, ["create", source, "--json"])).code).toBe(0);
			const relative = `media/${name}`;
			mkdirSync(join(source, "media"), { recursive: true });
			writeFileSync(join(source, relative), bytes);
			await apply(a, source, [
				{
					type: "asset.add",
					params: {
						id: "voice",
						kind: "audio",
						name,
						source: { root: "project", path: relative, sha256: hash },
						props: { duration_us: 500_000 },
					},
				},
			]);
			const before = await doc(a, source);
			const out = await cli(a.dataDir, [
				"--project",
				source,
				"bundle",
				"export",
				"--json",
			]);
			expect(out.code).toBe(0);
			const imported = await cli(b.dataDir, [
				"bundle",
				"import",
				out.json.bundle.path,
				"--into",
				target,
				"--json",
			]);
			expect(imported.code, imported.stderr).toBe(0);
			const after = await doc(b, target);
			expect(after.id).toBe(before.id);
			expect(hashDocument(after)).toBe(hashDocument(before));
			expect(
				after.assets.find((asset) => asset.id === "voice")?.source,
			).toEqual({ root: "project", path: relative, sha256: hash });
			expect(readFileSync(join(target, relative))).toEqual(bytes);
		}
	}, 60_000);

	test("export -> import in another data folder: same document hash and bytes; left-out files by sha256; library restore; refusals", async () => {
		const project = join(root, "a/bundle-me");
		const made = await cli(a.dataDir, [
			"create",
			project,
			"--name",
			"묶음 시험",
			"--json",
		]);
		expect(made.code).toBe(0);
		mkdirSync(join(project, "media"), { recursive: true });
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=64x64",
			"-frames:v",
			"1",
			join(project, "media/pic.png"),
		]);
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=blue:s=64x64",
			"-frames:v",
			"1",
			join(project, "media/gone.png"),
		]);
		cpSync(join(library, "sfx/chime.wav"), join(project, "media/chime.wav"));
		const file = (rel: string) => {
			const bytes = readFileSync(join(project, rel));
			return { sha256: sha256(bytes), bytes: bytes.byteLength };
		};
		const pic = file("media/pic.png");
		const gone = file("media/gone.png");
		const chime = file("media/chime.wav");
		await apply(a, project, [
			{ type: "track.add", params: { id: "trk_v", type: "visual", layer: 0 } },
			{ type: "track.add", params: { id: "trk_a", type: "audio" } },
			...[
				["pic", "media/pic.png", pic, 0],
				["pic2", "media/pic.png", pic, 1_000_000],
				["gone", "media/gone.png", gone, 2_000_000],
			].map(([id, path, f, at]) => ({
				type: "segment.add",
				params: {
					track_id: "trk_v",
					id: `seg_${id}`,
					at_us: at,
					duration_us: 1_000_000,
					asset: {
						id: `asset_${id}`,
						kind: "image",
						name: `${id}.png`,
						source: { root: "project", path, ...(f as object) },
						props: { width: 64, height: 64 },
					},
				},
			})),
			{
				type: "segment.add",
				params: {
					track_id: "trk_a",
					id: "seg_chime",
					at_us: 0,
					duration_us: 500_000,
					source: { in_us: 0, out_us: 500_000 },
					asset: {
						id: "asset_chime",
						kind: "audio",
						name: "sfx_026-chime.wav",
						source: { root: "project", path: "media/chime.wav", ...chime },
						props: { duration_us: 500_000 },
					},
				},
			},
		]);
		rmSync(join(project, "media/gone.png"));
		const source = await doc(a, project);

		const out = await cli(a.dataDir, [
			"--project",
			project,
			"bundle",
			"export",
			"--json",
		]);
		expect(out.code).toBe(0);
		const bundle = out.json.bundle;
		expect(bundle.path).toBe(
			join(project, `exports/묶음-시험-r${bundle.revision}.fishcut-bundle`),
		);
		expect(existsSync(bundle.path)).toBe(true);
		expect(bundle.document_hash).toBe(hashDocument(source));
		expect(bundle.files).toBe(1); // pic and pic2 share one file
		expect(
			bundle.left_out.map(
				(l: { asset_id: string; reason: string; sha256: string }) => [
					l.asset_id,
					l.reason,
					l.sha256,
				],
			),
		).toEqual([
			["asset_chime", "library-audio", chime.sha256],
			["asset_gone", "missing", gone.sha256],
		]);
		const human = await cli(a.dataDir, [
			"--project",
			project,
			"bundle",
			"export",
			"--out",
			join(root, "copy.fishcut-bundle"),
		]);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain(
			`left out asset_gone media/gone.png sha256 ${gone.sha256} (missing)`,
		);

		// another data folder, no library: same hash, same bytes, both left-out files reported by sha256
		const into = join(root, "b/imported");
		const imported = await cli(b.dataDir, [
			"bundle",
			"import",
			bundle.path,
			"--into",
			into,
			"--json",
		]);
		if (imported.code !== 0) console.error(imported.stdout);
		expect(imported.code).toBe(0);
		expect(imported.json.project.path).toBe(into);
		expect(imported.json.bundle.document_hash).toBe(bundle.document_hash);
		expect(hashDocument(await doc(b, into))).toBe(hashDocument(source));
		expect(readFileSync(join(into, "document.json"), "utf8")).toBe(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		expect(sha256(readFileSync(join(into, "media/pic.png")))).toBe(pic.sha256);
		expect(existsSync(join(into, "media/chime.wav"))).toBe(false);
		const missing = imported.json.bundle.missing as {
			asset_id: string;
			sha256: string;
			reason: string;
			library_id?: string;
			relink: string;
		}[];
		expect(missing.map((m) => [m.asset_id, m.sha256, m.reason])).toEqual([
			["asset_chime", chime.sha256, "library-audio"],
			["asset_gone", gone.sha256, "missing"],
		]);
		expect(missing[0]?.library_id).toBe("sfx_026");
		expect(missing[0]?.relink).toContain(chime.sha256);

		// the same project is open in b now: a second import there is refused before any folder is made
		const twice = await cli(b.dataDir, [
			"bundle",
			"import",
			bundle.path,
			"--json",
		]);
		expect(twice.code).toBe(1);
		expect(twice.json.error.code).toBe("project_id_conflict");
		expect(
			existsSync(join(root, "b/projects"))
				? readdirSync(join(root, "b/projects"))
				: [],
		).toEqual([]);

		// a library with the same bytes gives the chime back; without --into it lands in the projects folder
		const restored = await cli(c.dataDir, [
			"bundle",
			"import",
			bundle.path,
			"--json",
		]);
		expect(restored.code).toBe(0);
		const cPath = restored.json.project.path as string;
		expect(cPath.startsWith(join(root, "c/projects/"))).toBe(true);
		expect(restored.json.bundle.restored).toEqual([
			{
				asset_id: "asset_chime",
				library_id: "sfx_026",
				path: "media/chime.wav",
			},
		]);
		expect(
			restored.json.bundle.missing.map((m: { asset_id: string }) => m.asset_id),
		).toEqual(["asset_gone"]);
		expect(sha256(readFileSync(join(cPath, "media/chime.wav")))).toBe(
			chime.sha256,
		);
		const humanImport = await cli(b.dataDir, [
			"bundle",
			"import",
			join(root, "copy.fishcut-bundle"),
			"--into",
			join(root, "b/x"),
		]);
		expect(humanImport.code).toBe(1); // still the same id open in b
		expect(existsSync(join(root, "b/x"))).toBe(false);

		// not a bundle, or a folder that is already a project: refused, nothing written
		const junk = join(root, "junk.fishcut-bundle");
		writeFileSync(junk, "not a tar");
		const bad = await cli(c.dataDir, [
			"bundle",
			"import",
			junk,
			"--into",
			join(root, "c/junk"),
			"--json",
		]);
		expect(bad.json.error.code).toBe("bundle_invalid");
		expect(existsSync(join(root, "c/junk"))).toBe(false);
		const onto = await cli(a.dataDir, [
			"bundle",
			"import",
			junk,
			"--into",
			project,
			"--json",
		]);
		expect(onto.json.error.code).toBe("bundle_invalid");
		const usage = await cli(a.dataDir, ["bundle", "pack", "--json"]);
		expect(usage.json.error.code).toBe("usage");
	}, 60_000);
});

describe("language version (#682)", () => {
	test("Korean dev-demo -> create --from --lang en -> translate -> narration (fake) -> align -> subtitles -> mp4; its bundle opens elsewhere with the same hash and length", async () => {
		const ko = join(root, "a/ko");
		const proc = Bun.spawn(["bash", BUILD, ko], {
			cwd: REPO,
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				DEV_DEMO_TTS: "fake",
				DEV_DEMO_AUDIO_DIR: join(root, "no-library/audio"),
				FISHCUT_DATA_DIR: a.dataDir,
				FISHCUT_SOCKET: a.socket,
			},
		});
		const [buildOut, buildErr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (code !== 0) console.error(buildErr.slice(-3000), buildOut);
		expect(code).toBe(0);
		const koBefore = readFileSync(join(ko, "document.json"), "utf8");
		const koDoc = await doc(a, ko);
		const koShow = await cli(a.dataDir, ["--project", ko, "show", "--json"]);
		const koRevision = koShow.json.project.revision as number;

		const en = join(root, "a/en");
		const made = await cli(a.dataDir, [
			"create",
			en,
			"--from",
			ko,
			"--lang",
			"en",
			"--json",
		]);
		if (made.code !== 0) console.error(made.stdout, made.stderr);
		expect(made.code).toBe(0);
		const report = made.json.language_version;
		expect(report.language).toBe("en");
		expect(report.source_language).toBe("ko");
		expect(report.removed.narration.length).toBe(1);
		expect(report.removed.subtitles.length).toBeGreaterThan(0);
		expect(report.cleared_word_times).toBeGreaterThan(0);
		expect(report.lines).toBe(6);
		expect(report.check.ok).toBe(false);
		expect(
			report.check.items.filter((i: { kind: string }) => i.kind === "line")
				.length,
		).toBe(6);
		// the source is unchanged; the version records it
		expect(readFileSync(join(ko, "document.json"), "utf8")).toBe(koBefore);
		let enDoc = await doc(a, en);
		expect(enDoc.id).not.toBe(koDoc.id);
		expect(enDoc.language).toBe("en");
		expect(enDoc.derived_from).toEqual({
			document_id: koDoc.id,
			path: ko,
			revision: koRevision,
			document_hash: hashDocument(koDoc),
			language: "ko",
		});
		// the pictures came along as files of the new project
		for (const asset of enDoc.assets)
			if (asset.source)
				expect(sha256(readFileSync(join(en, asset.source.path)))).toBe(
					asset.source.sha256,
				);
		const human = await cli(a.dataDir, [
			"create",
			join(root, "a/en2"),
			"--from",
			ko,
			"--lang",
			"en",
		]);
		expect(human.stdout).toContain("created the en version");
		expect(human.stdout).toContain("(Hangul)");
		expect(human.stdout).toContain("check the picture for words by eye");
		const same = await cli(a.dataDir, [
			"create",
			"--from",
			ko,
			"--lang",
			"ko",
			"--json",
		]);
		expect(same.json.error.code).toBe("same_language");
		const fr = await cli(a.dataDir, [
			"create",
			"--from",
			ko,
			"--lang",
			"fr",
			"--json",
		]);
		expect(fr.json.error.code).toBe("language_unsupported");
		const half = await cli(a.dataDir, ["create", "--from", ko, "--json"]);
		expect(half.json.error.code).toBe("usage");

		// the translation: same line ids, other words; the titles too; then the plan for English
		const lines = [
			"Make a short with one terminal line",
			"You can make a whole vertical short from start to finish with a few terminal commands and never open an editor",
			"Put in a script and the voice model on your computer reads it, times every word and the subtitles land right on it",
			"The two title lines on top, the white title card and the music come from the same commands, and one export gives the video",
			"The first time you have to download the voice model, which takes a while, and right now it is tuned for the Mac",
			"Edits from the editor land in the same history, so people and AI can take turns and one undo takes it back",
		].map((text, i) => ({ id: `l${i + 1}`, text }));
		await apply(
			a,
			en,
			[
				{ type: "script.set", params: { lines } },
				{
					type: "frame.set_title",
					params: {
						frame: "letterbox",
						style: "dev-demo",
						lines: ["Make a short", "with one terminal line"],
					},
				},
				{ type: "script.estimate", params: {} },
			],
			"번역",
		);
		const check = await cli(a.dataDir, [
			"--project",
			en,
			"language",
			"check",
			"--json",
		]);
		expect(
			check.json.check.items.filter(
				(i: { kind: string }) => i.kind !== "picture",
			),
		).toEqual([]);
		expect(check.code).toBe(0);
		const koCheck = await cli(a.dataDir, [
			"--project",
			ko,
			"language",
			"check",
			"--lang",
			"en",
		]);
		expect(koCheck.code).toBe(1);
		expect(koCheck.stdout).toContain("language en: FAIL");

		// narration: no language in the params, the document's (en) decides; then align and subtitles
		const synth = await cli(a.dataDir, [
			"--project",
			en,
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({
				track_id: "trk_narration",
				at_us: 0,
				style: "dev-demo",
				model: "fake-tts-model",
				voice: "x",
			}),
			"--wait",
			"--json",
		]);
		if (synth.code !== 0) console.error(synth.stdout);
		expect(synth.code).toBe(0);
		const narration = synth.json.job.result.segment_id as string;
		const align = await cli(a.dataDir, [
			"--project",
			en,
			"speech",
			"align",
			"--params",
			JSON.stringify({ segment_id: narration, model: "fake-align-model" }),
			"--wait",
			"--json",
		]);
		expect(align.code, align.stdout + align.stderr).toBe(0);
		await apply(
			a,
			en,
			[
				{
					type: "subtitles.build",
					params: { frame: "letterbox", style: "dev-demo" },
				},
			],
			"자막",
		);
		enDoc = await doc(a, en);
		const voice = enDoc.assets.find((m) =>
			enDoc.tracks
				.find((t) => t.id === "trk_narration")
				?.segments.some((s) => s.asset_id === m.id),
		);
		expect(voice?.provenance?.params?.language).toBe("en");
		// every screen picture is bound to its line's first word and follows the English narration
		const words = new Map(
			enDoc.script.lines.flatMap((l) => l.words).map((w) => [w.id, w]),
		);
		const screens =
			enDoc.tracks.find((t) => t.id === "trk_screen")?.segments ?? [];
		expect(screens.length).toBe(5);
		for (const s of screens) {
			expect(s.timing).toBe("measured");
			const start = s.anchors?.start;
			expect(start?.word_id).toMatch(/^l[2-6]\.w1$/);
			expect(s.at_us).toBe(
				(words.get(start?.word_id ?? "")?.start_us ?? -1) +
					(start?.offset_us ?? 0),
			);
		}
		const subs =
			enDoc.tracks.find((t) => t.id === "trk_subtitle")?.segments ?? [];
		expect(subs.length).toBeGreaterThan(0);

		// the version's bundle opens in another data folder with the same hash
		const out = await cli(a.dataDir, [
			"--project",
			en,
			"bundle",
			"export",
			"--json",
		]);
		expect(out.code).toBe(0);
		expect(out.json.bundle.left_out).toEqual([]);
		const moved = join(root, "b/en");
		const imported = await cli(b.dataDir, [
			"bundle",
			"import",
			out.json.bundle.path,
			"--into",
			moved,
			"--json",
		]);
		expect(imported.code).toBe(0);
		expect(imported.json.bundle.missing).toEqual([]);
		expect(hashDocument(await doc(b, moved))).toBe(hashDocument(enDoc));

		if (!electron) return;
		const durations: number[] = [];
		for (const [daemon, project] of [
			[a, en],
			[b, moved],
		] as const) {
			const exported = await cli(daemon.dataDir, [
				"--project",
				project,
				"export",
				"--skip-stage-check",
				"--wait",
				"--json",
			]);
			if (exported.code !== 0) console.error(exported.stdout, exported.stderr);
			expect(exported.code).toBe(0);
			const file = join(project, exported.json.job.result.path);
			expect(statSync(file).size).toBeGreaterThan(0);
			durations.push(ffprobeDuration(file));
		}
		const frame = 1 / 30;
		expect(Math.abs((durations[0] ?? 0) - (durations[1] ?? -1))).toBeLessThan(
			frame,
		);
		const lastEnd = Math.max(
			...enDoc.tracks.flatMap((t) =>
				t.segments.map((s) => s.at_us + s.duration_us),
			),
		);
		expect(Math.abs((durations[0] ?? 0) - lastEnd / 1e6)).toBeLessThan(
			2 * frame,
		);
	}, 300_000);
});
