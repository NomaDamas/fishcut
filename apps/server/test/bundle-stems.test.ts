import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { hashDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	BUNDLE_DOCUMENT,
	BUNDLE_MANIFEST,
	type BundleManifest,
	bundleFilePath,
} from "@fishcut/core/project";
import {
	createLanguageVersion,
	exportBundle,
	importBundle,
} from "../src/bundle.ts";
import { ProjectRegistry } from "../src/projects.ts";

test("separated reference files survive bundle and language transfers; absent and legacy stems are reported", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-bundle-stems-"));
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	const projects = new ProjectRegistry(runner);
	const destination = new ProjectRegistry(runner);
	try {
		const project = projects.open(join(dir, "source"), {
			create: true,
			name: "stems",
		}).project;
		const vocals = "media/stems/one/vocals.wav";
		const background = "media/stems/one/background.wav";
		const original = "media/reference.mp4";
		const bytes = Buffer.from("reference");
		const stem = Buffer.from("one set of stem bytes at two paths");
		const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
		mkdirSync(join(project.dir, "media/stems/one"), { recursive: true });
		writeFileSync(join(project.dir, original), bytes);
		for (const path of [vocals, background])
			writeFileSync(join(project.dir, path), stem);
		const edit = project.apply({
			actor: "system",
			label: "separated reference",
			commands: [
				{
					type: "asset.add",
					params: {
						id: "ref",
						kind: "reference",
						source: { root: "project", path: original, sha256 },
						props: { duration_us: 100, width: 20, height: 20 },
					},
				},
				{
					type: "reference.set_stems",
					params: {
						reference_id: "ref",
						vocals_path: vocals,
						background_path: background,
						separated_with: "test",
					},
				},
			],
		});
		expect(edit.ok).toBe(true);
		const bundle = await exportBundle(
			project,
			join(dir, "stems.fishcut-bundle"),
		);
		expect(bundle.files).toBe(2);
		expect(bundle.left_out).toEqual([]);
		const imported = await importBundle(destination, {
			bundle: bundle.path,
			into: join(dir, "imported"),
		});
		expect(imported.result.missing).toEqual([]);
		expect(imported.result.document_hash).toBe(hashDocument(project.doc));
		const derived = await createLanguageVersion(projects, project, {
			language: "en",
			into: join(dir, "english"),
		});
		for (const target of [imported.project, derived.project])
			for (const path of [vocals, background])
				expect(readFileSync(join(target.dir, path))).toEqual(stem);

		const entries = await new Bun.Archive(
			await Bun.file(bundle.path).bytes(),
		).files();
		const manifestFile = entries.get(BUNDLE_MANIFEST);
		const documentFile = entries.get(BUNDLE_DOCUMENT);
		if (!manifestFile || !documentFile)
			throw new Error("missing required bundle entries");
		const manifest: BundleManifest = JSON.parse(await manifestFile.text());
		const legacy = new Bun.Archive({
			[BUNDLE_MANIFEST]: JSON.stringify({
				...manifest,
				files: manifest.files.filter((f) => f.sha256 === sha256),
			}),
			[BUNDLE_DOCUMENT]: await documentFile.text(),
			[bundleFilePath(sha256)]: bytes,
		});
		destination.closeAll();
		const restored = await importBundle(destination, {
			bundle: await legacy.bytes(),
			into: join(dir, "legacy"),
		});
		expect(
			restored.result.missing.map((m) => [m.path, m.reason, m.sha256]),
		).toEqual([
			[vocals, "missing-stem", undefined],
			[background, "missing-stem", undefined],
		]);
		rmSync(join(project.dir, vocals));
		const partial = await exportBundle(
			project,
			join(dir, "partial.fishcut-bundle"),
		);
		expect(partial.left_out.map((m) => [m.path, m.reason, m.sha256])).toEqual([
			[vocals, "missing-stem", undefined],
		]);
		await expect(
			createLanguageVersion(projects, project, {
				language: "en",
				into: join(dir, "incomplete"),
			}),
		).rejects.toThrow(/vocals.wav/);
		expect(existsSync(join(dir, "incomplete"))).toBe(false);
		const alias = project.apply({
			actor: "system",
			label: "offline primary",
			commands: [
				{
					type: "asset.add",
					params: {
						id: "offline-primary",
						kind: "audio",
						source: {
							root: "project",
							path: background,
							sha256: "0".repeat(64),
						},
						props: { duration_us: 10 },
					},
				},
			],
		});
		expect(alias.ok).toBe(true);
		const conflictPath = join(dir, "conflict.fishcut-bundle");
		await expect(exportBundle(project, conflictPath)).rejects.toMatchObject({
			body: { code: "bundle_corrupt" },
		});
		expect(existsSync(conflictPath)).toBe(false);
	} finally {
		projects.closeAll();
		destination.closeAll();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a library path shared with a reference stem follows the exclusion; older packed aliases are restored once", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-bundle-stem-library-"));
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	const source = new ProjectRegistry(runner);
	const destination = new ProjectRegistry(runner);
	const previousLibrary = process.env.FISHCUT_LIBRARY_AUDIO_DIR;
	const sha = (bytes: Uint8Array) =>
		new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
	try {
		const project = source.open(join(dir, "source"), {
			create: true,
			name: "alias",
		}).project;
		const ref = "media/reference.mp4";
		const path = "media/stems/one/background.wav";
		const video = Buffer.from("video"),
			audio = Buffer.from("sound");
		mkdirSync(join(project.dir, "media/stems/one"), { recursive: true });
		writeFileSync(join(project.dir, ref), video);
		writeFileSync(join(project.dir, path), audio);
		const locator = { root: "project", path, sha256: sha(audio) };
		const edit = project.apply({
			actor: "system",
			label: "shared separated audio",
			commands: [
				{
					type: "asset.add",
					params: {
						id: "ref",
						kind: "reference",
						source: { root: "project", path: ref, sha256: sha(video) },
						props: {
							duration_us: 100,
							width: 20,
							height: 20,
							background_path: path,
						},
					},
				},
				{
					type: "asset.add",
					params: {
						id: "sound",
						kind: "audio",
						name: "sfx_026-chime.wav",
						source: locator,
						props: { duration_us: 100 },
					},
				},
				{
					type: "asset.add",
					params: {
						id: "alias",
						kind: "audio",
						name: "background.wav",
						source: locator,
						props: { duration_us: 100 },
					},
				},
			],
		});
		expect(edit.ok).toBe(true);
		const exported = await exportBundle(
			project,
			join(dir, "alias.fishcut-bundle"),
		);
		const entries = await new Bun.Archive(
			await Bun.file(exported.path).bytes(),
		).files();
		expect(entries.has(bundleFilePath(sha(audio)))).toBe(false);
		expect(exported.left_out.map((x) => [x.asset_id, x.reason])).toEqual([
			["sound", "library-audio"],
			["alias", "library-audio"],
		]);
		const lib = join(dir, "lib/audio");
		mkdirSync(join(lib, "sfx"), { recursive: true });
		const soundFile = join(lib, "sfx/chime.wav");
		writeFileSync(
			join(lib, "index.jsonl"),
			JSON.stringify({
				id: "sfx_026",
				kind: "sfx",
				name: "chime",
				path: "audio/sfx/chime.wav",
			}),
		);
		process.env.FISHCUT_LIBRARY_AUDIO_DIR = lib;
		const restore = async (bundle: string | Uint8Array, name: string) => {
			destination.closeAll();
			return importBundle(destination, { bundle, into: join(dir, name) });
		};
		for (const local of ["missing", "wrong", "matching"]) {
			if (local === "wrong") writeFileSync(soundFile, "other bytes");
			if (local === "matching") writeFileSync(soundFile, audio);
			const { result, project: restored } = await restore(exported.path, local);
			expect(result.missing.map((m) => m.asset_id)).toEqual(
				local === "matching" ? [] : ["sound", "alias"],
			);
			if (local === "matching") {
				expect(readFileSync(join(restored.dir, path))).toEqual(audio);
				expect(result.restored.map((r) => r.path)).toEqual([path]);
			} else expect(existsSync(join(restored.dir, path))).toBe(false);
		}
		const manifestFile = entries.get(BUNDLE_MANIFEST);
		const document = entries.get(BUNDLE_DOCUMENT);
		if (!manifestFile || !document)
			throw new Error("missing project bundle entries");
		const manifest: BundleManifest = JSON.parse(await manifestFile.text());
		const legacy = async (bytes: Buffer) =>
			new Bun.Archive({
				[BUNDLE_MANIFEST]: JSON.stringify({
					...manifest,
					files: [
						...manifest.files,
						{
							assets: [{ id: "ref", path }],
							sha256: sha(bytes),
							bytes: bytes.length,
						},
					],
				}),
				[BUNDLE_DOCUMENT]: await document.text(),
				[bundleFilePath(sha(video))]: video,
				[bundleFilePath(sha(bytes))]: bytes,
			}).bytes();
		const previous = await legacy(audio);
		for (const library of [lib, join(dir, "empty-library")]) {
			process.env.FISHCUT_LIBRARY_AUDIO_DIR = library;
			const restored = await restore(
				previous,
				library === lib ? "legacy-local" : "legacy-alone",
			);
			expect(restored.result.missing).toEqual([]);
			expect(restored.result.restored).toEqual([]);
			expect(readFileSync(join(restored.project.dir, path))).toEqual(audio);
		}
		await expect(
			restore(await legacy(Buffer.from("conflict")), "failed"),
		).rejects.toMatchObject({ body: { code: "bundle_corrupt" } });
		expect(existsSync(join(dir, "failed"))).toBe(false);
	} finally {
		if (previousLibrary === undefined)
			delete process.env.FISHCUT_LIBRARY_AUDIO_DIR;
		else process.env.FISHCUT_LIBRARY_AUDIO_DIR = previousLibrary;
		destination.closeAll();
		source.closeAll();
		rmSync(dir, { recursive: true, force: true });
	}
});
