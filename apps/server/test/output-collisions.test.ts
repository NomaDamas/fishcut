// 46a8a8ab3, #1974: use isolated outputs and generate preoccupied fallback names. No user media.
import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { hashDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { BUNDLE_EXTENSION } from "@fishcut/core/project";
import { exportBundle } from "../src/bundle.ts";
import { exportJob, exportWorkerJob } from "../src/export/export-job.ts";
import { publishFiles } from "../src/export/publish-files.ts";
import {
	type RenderNames,
	renderPaths,
	selectRenderOutput,
} from "../src/export/render-output.ts";
import type { Job } from "../src/jobs.ts";
import { projectOutputFolder } from "../src/output.ts";
import { Project } from "../src/project.ts";

const fixtures: Project[] = [];
afterEach(() => {
	for (const p of fixtures.splice(0)) {
		p.close();
		rmSync(p.dir, { recursive: true, force: true });
	}
});
function project() {
	const dir = realpathSync(mkdtempSync("/tmp/fc-collision."));
	const p = Project.open(
		dir,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "occupied" },
	);
	fixtures.push(p);
	return p;
}

test("bundles skip every unrelated fallback, preserve it, and reuse the matching bundle", async () => {
	for (const count of [1, 2, 4]) {
		const p = project();
		const dir = projectOutputFolder(p.dir);
		if (!dir.startsWith(`${p.dir}/`))
			throw new Error("expected a per-project test output folder");
		const first = await exportBundle(p);
		writeFileSync(first.path, "unrelated plain file");
		const base = join(
			dirname(first.path),
			`occupied-r0-${hashDocument(p.doc).slice(0, 8)}`,
		);
		const suffix = (n: number) =>
			base + (n === 1 ? "" : `-${n}`) + BUNDLE_EXTENSION;
		for (let i = 1; i <= count; i++) writeFileSync(suffix(i), `unrelated ${i}`);
		const named = await exportBundle(p);
		expect(named.path).toBe(suffix(count + 1));
		// A tar written in the next second has different header bytes but the same members.
		if (count === 1) await Bun.sleep(1100);
		expect((await exportBundle(p)).path).toBe(named.path);
		expect(readFileSync(first.path, "utf8")).toBe("unrelated plain file");
		for (let i = 1; i <= count; i++)
			expect(readFileSync(suffix(i), "utf8")).toBe(`unrelated ${i}`);
	}
});

test("concurrent bundle writes have independent staging files", async () => {
	const p = project();
	const results = await Promise.all(
		Array.from({ length: 6 }, () => exportBundle(p)),
	);
	expect(new Set(results.map((r) => r.path)).size).toBe(1);
	const chosen = results[0]?.path;
	if (!chosen) throw new Error("missing bundle");
	const files = await new Bun.Archive(
		await Bun.file(chosen).arrayBuffer(),
	).files();
	expect(files.has("document.json")).toBe(true);
	expect(readdirSync(dirname(chosen))).toEqual([basename(chosen)]);
});

test("an actual sound export reselects its name when both planned names are occupied after preparation", async () => {
	const p = project();
	const edit = p.apply({
		commands: [
			{ type: "track.add", params: { id: "visual", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "visual",
					id: "title",
					at_us: 0,
					duration_us: 300000,
					asset: { id: "words", kind: "text", props: { text: "fixture" } },
				},
			},
		],
		actor: "human",
		label: "render fixture",
	});
	if (!edit.ok) throw new Error(JSON.stringify(edit.errors));
	const prepared = exportJob.prepare(
		p,
		{ video: false, audio: "wav" },
		{ local: true },
	);
	const plain = prepared.worker.out as string;
	if (!plain.startsWith(`${p.dir}/`))
		throw new Error("expected a per-project test output folder");
	const fallback = `${plain.slice(0, -4)}-${hashDocument(p.doc).slice(0, 8)}.wav`;
	writeFileSync(plain, "existing plain");
	writeFileSync(fallback, "existing fallback");
	const raw = await exportWorkerJob.run(prepared.worker, {
		jobId: "collision",
		dataDir: p.dir,
		signal: new AbortController().signal,
		progress: () => {},
		notice: () => {},
	});
	const result = prepared.finish(p, raw, { id: "collision" } as Job) as {
		file: string;
		path: string;
	};
	expect(result.file).toBe(fallback.replace(/\.wav$/, "-2.wav"));
	expect(result.path).toBe(`exports/${basename(result.file)}`);
	expect(readFileSync(result.file).subarray(0, 4).toString()).toBe("RIFF");
	expect(readFileSync(plain, "utf8")).toBe("existing plain");
	expect(readFileSync(fallback, "utf8")).toBe("existing fallback");
	const next = exportJob.prepare(
		p,
		{ video: false, audio: "wav" },
		{ local: true },
	);
	expect(next.worker.out).toBe(result.file);
	const manual = Buffer.alloc(lstatSync(result.file).size, 0x71);
	const replacedAt = lstatSync(result.file).mtime;
	rmSync(result.file);
	writeFileSync(result.file, manual);
	utimesSync(result.file, replacedAt, replacedAt);
	const nextRaw = await exportWorkerJob.run(next.worker, {
		jobId: "replacement",
		dataDir: p.dir,
		signal: new AbortController().signal,
		progress: () => {},
		notice: () => {},
	});
	const renamed = next.finish(p, nextRaw, { id: "replacement" } as Job) as {
		file: string;
	};
	expect(renamed.file).not.toBe(result.file);
	expect(readFileSync(result.file)).toEqual(manual);
	const explicit = exportJob.prepare(
		p,
		{ video: false, audio: "wav", out: "chosen.wav" },
		{ local: true },
	);
	const chosen = join(p.dir, "chosen.wav");
	writeFileSync(chosen, "replace these bytes");
	const explicitRaw = await exportWorkerJob.run(explicit.worker, {
		jobId: "explicit",
		dataDir: p.dir,
		signal: new AbortController().signal,
		progress: () => {},
		notice: () => {},
	});
	expect(
		explicit.finish(p, explicitRaw, { id: "explicit" } as Job),
	).toMatchObject({ file: chosen });
	expect(readFileSync(chosen).subarray(0, 4).toString()).toBe("RIFF");
}, 30_000);

test("a same-size replacement between worker publication and finish never becomes a successful export record", async () => {
	const p = project();
	const edit = p.apply({
		commands: [
			{ type: "track.add", params: { id: "visual", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "visual",
					id: "s",
					duration_us: 200_000,
					at_us: 0,
					asset: { id: "words", kind: "text", props: { text: "sample" } },
				},
			},
		],
		actor: "human",
		label: "fixture",
	});
	if (!edit.ok) throw new Error(JSON.stringify(edit.errors));
	const prepared = exportJob.prepare(
		p,
		{ video: false, audio: "wav" },
		{ local: true },
	);
	const raw = await exportWorkerJob.run(prepared.worker, {
		jobId: "raced",
		dataDir: p.dir,
		signal: new AbortController().signal,
		progress: () => {},
		notice: () => {},
	});
	const out = prepared.worker.out as string;
	const replacement = join(p.dir, "replacement");
	writeFileSync(replacement, Buffer.alloc(lstatSync(out).size, 0x42));
	renameSync(replacement, out);
	expect(() => prepared.finish(p, raw, { id: "raced" } as Job)).toThrow(
		"changed before recording",
	);
	expect(existsSync(join(p.dir, ".fishcut", "exports.jsonl"))).toBe(false);
	expect(readFileSync(out)[0]).toBe(0x42);
});
test("an unowned audio or cover sibling reserves its name even when the main file is ours", () => {
	const p = project();
	const names: RenderNames = {
		project: p.dir,
		stem: "sample",
		revision: 2,
		hash: "a".repeat(64),
		folder: p.dir,
		ext: ".mp4",
		audioExt: ".wav",
		coverDir: p.dir,
	};
	const plain = "sample-r2.mp4";
	const [main, audio, cover] = renderPaths(names, plain);
	if (!main || !audio || !cover)
		throw new Error("expected a complete render set");
	writeFileSync(main, "same");
	writeFileSync(
		join(p.dir, ".fishcut", "exports.jsonl"),
		JSON.stringify({
			path: basename(main),
			document_hash: names.hash,
			bytes: 4,
			created_at: new Date().toISOString(),
		}),
	);
	for (const reserved of [audio, cover]) {
		symlinkSync(join(p.dir, "missing-target"), reserved);
		expect(selectRenderOutput(names).name).toBe("sample-r2-aaaaaaaa.mp4");
		rmSync(reserved);
	}
	expect(selectRenderOutput(names).name).toBe(plain);
	// A legacy record naming a cover but lacking its size cannot prove the file came from that render.
	writeFileSync(cover, "a real unrelated cover");
	writeFileSync(
		join(p.dir, ".fishcut", "exports.jsonl"),
		JSON.stringify({
			path: basename(main),
			document_hash: names.hash,
			bytes: 4,
			created_at: new Date().toISOString(),
			cover_path: basename(cover),
		}),
	);
	expect(selectRenderOutput(names).name).toBe("sample-r2-aaaaaaaa.mp4");
	expect(readFileSync(cover, "utf8")).toBe("a real unrelated cover");
});

test("newer same-size files and incomplete ownership records reserve the old name", () => {
	const p = project();
	const names: RenderNames = {
		project: p.dir,
		stem: "old",
		revision: 0,
		hash: "b".repeat(64),
		folder: p.dir,
		ext: ".mp4",
		audioExt: null,
		coverDir: null,
	};
	const plain = "old-r0.mp4";
	const file = join(p.dir, plain);
	writeFileSync(file, "1234");
	const t = Date.now() - 10_000;
	utimesSync(file, new Date(t + 2000), new Date(t + 2000));
	for (const evidence of [
		{ bytes: 4, created_at: new Date(t).toISOString() },
		{ bytes: 4 },
		{ created_at: new Date().toISOString() },
	]) {
		writeFileSync(
			join(p.dir, ".fishcut", "exports.jsonl"),
			JSON.stringify({ path: plain, document_hash: names.hash, ...evidence }),
		);
		expect(selectRenderOutput(names).name).toBe("old-r0-bbbbbbbb.mp4");
	}
});

test("a late install failure leaves verified originals untouched and cleans up any new siblings", () => {
	const p = project();
	const primary = join(p.dir, "result");
	const sidecar = join(p.dir, "sound");
	const cover = join(p.dir, "cover");
	const staged = join(p.dir, "rendered");
	writeFileSync(staged, "new bytes");
	writeFileSync(primary, "old result");
	writeFileSync(sidecar, "old sound");
	const before = readdirSync(p.dir);
	expect(() =>
		publishFiles([
			{ staged, target: cover, previous: undefined },
			{ staged, target: primary, previous: lstatSync(primary) },
			{
				staged: join(p.dir, "no-staged-audio"),
				target: join(p.dir, "new-sidecar"),
				previous: undefined,
			},
		]),
	).toThrow();
	expect(readFileSync(primary, "utf8")).toBe("old result");
	expect(readFileSync(sidecar, "utf8")).toBe("old sound");
	expect(readdirSync(p.dir)).toEqual(before);
});

test("a replacement arriving after a sibling was claimed survives rollback", () => {
	const p = project();
	const staged = join(p.dir, "staged");
	const claimed = join(p.dir, "first");
	const replacement = join(p.dir, "external");
	writeFileSync(staged, "ours");
	writeFileSync(replacement, "else");
	expect(() =>
		publishFiles([
			{ staged, target: claimed, previous: undefined },
			{
				get staged() {
					// Schedule a real replacement precisely after the first installation.
					renameSync(replacement, claimed);
					return join(p.dir, "missing");
				},
				target: join(p.dir, "last"),
				previous: undefined,
			},
		]),
	).toThrow();
	expect(readFileSync(claimed, "utf8")).toBe("else");
	expect(readFileSync(staged, "utf8")).toBe("ours");
});

test("explicit bundle destinations overwrite the exact named file", async () => {
	const p = project();
	const out = join(p.dir, "chosen.fishcut-bundle");
	writeFileSync(out, "replace this one");
	expect((await exportBundle(p, out)).path).toBe(out);
	expect(
		(await new Bun.Archive(await Bun.file(out).arrayBuffer()).files()).has(
			"document.json",
		),
	).toBe(true);
});
test("a concurrent claimant of any sibling keeps its bytes and releases partial claims", () => {
	const p = project();
	for (let collision = 0; collision < 3; collision++) {
		const files = Array.from({ length: 3 }, (_, i) => ({
			staged: join(p.dir, `src-${i}`),
			target: join(p.dir, `dest-${collision}-${i}`),
			previous: undefined,
		}));
		for (const f of files) writeFileSync(f.staged, "new bytes");
		const taken = files[collision]?.target;
		if (!taken) throw new Error("missing file");
		writeFileSync(taken, "another writer");
		expect(publishFiles(files)).toBe(false);
		expect(readFileSync(taken, "utf8")).toBe("another writer");
		for (const f of files)
			if (f.target !== taken) expect(existsSync(f.target)).toBe(false);
	}
});
