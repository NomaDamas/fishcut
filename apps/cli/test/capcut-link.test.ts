// `capcut link`, `capcut show --project` and `--project` on the edit commands (glossary 초안 연결, 소리 기록, #1533):
// a draft that Fishcut writes is linked to a Fishcut project, which records the sounds the draft plays and where each
// came from (found by sha256). Synthetic drafts and files made by the pinned ffmpeg, all values plainly fake; the daemon
// is a throwaway one (capcut-edit-env.ts) and the local sound kit is a temp manifest (never the real kit).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { originLine, sha256File } from "../src/capcut-edit/provenance.ts";
import { run } from "../src/cli.ts";

// 4c0a42b77: legitimate multi-line production notes and identifiers must stay
// on one output line in the CLI's source summary. The ordinary words survive.
test("generated sourced-sound descriptions flatten ordinary whitespace separators", () => {
	for (const separator of ["\t", "\n", "\r\n"]) {
		for (const origin of ["library", "fetched", "reference"] as const) {
			const words = `first${separator}last`;
			const line = originLine({
				key: "k",
				name: "name",
				path: "sample.wav",
				origin,
				recorded_at: "2020-01-01T00:00:00Z",
				reference_id: words,
				source: { id: words, title: words, author: words },
			});
			expect(line).toContain("first");
			expect(line).toContain("last");
			expect(line).not.toMatch(/[\r\n\t]/);
		}
	}
});

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const SLOW = 60_000;
const temp = mkdtempSync(join(tmpdir(), "capcut-link-cli-test-"));
afterAll(() => {
	delete process.env.FISHCUT_LOCAL_SOUNDS;
	rmSync(temp, { recursive: true, force: true });
});
// the test folder stands for ~/Movies: CapCut reads a file here in place (readable-media.ts)
process.env.FISHCUT_CAPCUT_READABLE_ROOTS = temp;
// never the real local sound kit: off until a test file's own manifest is set below
process.env.FISHCUT_LOCAL_SOUNDS = "";

const mediaDir = join(temp, "media-src");
mkdirSync(mediaDir);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(mediaDir, f), `fake bytes of ${f}`);
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", mediaDir), "utf8");
}

function ff(args: string[]) {
	const r = spawnSync(FFMPEG, ["-y", "-v", "error", ...args], {
		encoding: "utf8",
	});
	if (r.status !== 0) throw new Error(r.stderr);
}
const files = join(temp, "files");
mkdirSync(files);
const F = {
	reference: join(files, "reference.mp4"),
	mine: join(files, "mine.wav"),
	kit: join(files, "kit-whoosh.wav"),
};
if (have) {
	ff([
		"-f",
		"lavfi",
		"-i",
		"color=c=green:s=320x180:r=30:d=3",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=3",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-shortest",
		F.reference,
	]);
	ff(["-f", "lavfi", "-i", "sine=frequency=330:duration=2", F.mine]);
	ff(["-f", "lavfi", "-i", "sine=frequency=660:duration=1", F.kit]);
	// the local sound kit: a manifest that lists the kit file by its sha256 (Mixkit-shaped, but fake)
	writeFileSync(
		join(files, "manifest.jsonl"),
		`${JSON.stringify({
			id: "mix_fake_1",
			name: "Fake whoosh",
			path: "kit-whoosh.wav",
			source: "https://example.invalid/whoosh.wav",
			license: "Fake Free License",
			license_url: "https://example.invalid/license",
			sha256: sha256File(F.kit),
		})}\n`,
	);
	process.env.FISHCUT_LOCAL_SOUNDS = join(files, "manifest.jsonl");
}

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(args, {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}
const capcut = (args: string[]) => cli(["capcut", ...args]);
let n = 0;
/** A fresh fishcut-test-* copy of the synthetic draft (edited in place without flags). */
const fresh = (label: string): string => {
	const d = join(temp, "drafts", `fishcut-test-${label}-${n++}`);
	cpSync(join(src, "synthetic-basic"), d, { recursive: true });
	return d;
};
// biome-ignore lint/suspicious/noExplicitAny: tests read JSON the CLI printed
type Json = any;
const docOf = (project: string): Json =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));

async function projectWithReference(label: string): Promise<{
	project: string;
	referenceId: string;
}> {
	const project = join(temp, `project-${label}`);
	expect((await cli(["create", project, "--name", label])).code).toBe(0);
	const added = await cli([
		"--project",
		project,
		"reference",
		"add",
		F.reference,
		"--json",
	]);
	expect(added.code, added.err).toBe(0);
	return { project, referenceId: JSON.parse(added.out).reference_id };
}

describe("capcut link and --project (#1533)", () => {
	maybe(
		"an edit with --project links the draft it wrote and records each sound's origin",
		async () => {
			const { project, referenceId } = await projectWithReference("origins");
			const draft = fresh("origins");
			// the draft is not linked until a command asks for it
			const plain = await capcut([
				"asset",
				"add",
				draft,
				"--audio",
				F.mine,
				"--at",
				"3s",
			]);
			expect(plain.code, plain.err).toBe(0);
			expect(docOf(project).draft_links).toBeUndefined();

			const extract = await capcut([
				"asset",
				"add",
				draft,
				"--extract",
				F.reference,
				"--at",
				"0s",
				"--project",
				project,
				"--json",
			]);
			expect(extract.code, extract.err).toBe(0);
			const first = JSON.parse(extract.out);
			expect(first.provenance).toMatchObject({ changed: true });
			expect(first.provenance.sounds.map((s: Json) => s.origin).sort()).toEqual(
				["file", "file", "reference"],
			);
			const kitAdd = await capcut([
				"sfx",
				"add",
				draft,
				"--file",
				F.kit,
				"--at",
				"1s",
				"--project",
				project,
			]);
			expect(kitAdd.code, kitAdd.err).toBe(0);
			expect(kitAdd.out).toContain(
				"4 sounds recorded (1 new, 0 updated, 3 as before)",
			);

			const link = docOf(project).draft_links[0];
			expect(link).toMatchObject({ name: draft.split("/").at(-1) });
			expect(link.path.endsWith(draft.split("/").at(-1))).toBe(true);
			const byOrigin = Object.fromEntries(
				link.sounds.map((s: Json) => [s.origin, s]),
			);
			expect(byOrigin.reference).toMatchObject({
				reference_id: referenceId,
				sha256: sha256File(F.reference),
			});
			expect(byOrigin.library).toMatchObject({
				sha256: sha256File(F.kit),
				source: {
					id: "mix_fake_1",
					title: "Fake whoosh",
					license: "Fake Free License",
					url: "https://example.invalid/whoosh.wav",
				},
			});
			expect(byOrigin.file).toMatchObject({ sha256: sha256File(F.mine) });
		},
		SLOW,
	);

	maybe(
		"capcut link backfills a draft that was edited before, and a second run changes nothing",
		async () => {
			const { project } = await projectWithReference("backfill");
			const draft = fresh("backfill");
			for (const [verb, flag, file, at] of [
				["asset", "--extract", F.reference, "0s"],
				["sfx", "--file", F.kit, "1s"],
			] as const)
				expect(
					(await capcut([verb, "add", draft, flag, file, "--at", at])).code,
				).toBe(0);
			const linked = await capcut(["link", draft, "--project", project]);
			expect(linked.code, linked.err).toBe(0);
			expect(linked.out).toContain(
				"3 sounds recorded (3 new, 0 updated, 0 as before)",
			);
			expect(linked.out).toContain("the sound of reference");
			expect(linked.out).toContain("kit mix_fake_1");
			const before = readFileSync(join(project, "document.json"), "utf8");
			const again = JSON.parse(
				(await capcut(["link", draft, "--project", project, "--json"])).out,
			);
			expect(again).toMatchObject({ ok: true, changed: false });
			expect(again.unchanged).toHaveLength(3);
			expect(readFileSync(join(project, "document.json"), "utf8")).toBe(before);
		},
		SLOW,
	);

	maybe(
		"capcut show --project prints the references, their notes and the draft's sounds",
		async () => {
			const { project, referenceId } = await projectWithReference("show");
			const draft = fresh("show");
			await capcut([
				"asset",
				"add",
				draft,
				"--extract",
				F.reference,
				"--at",
				"0s",
			]);
			// before the link
			const unlinked = await capcut(["show", draft, "--project", project]);
			expect(unlinked.code, unlinked.err).toBe(0);
			expect(unlinked.out).toContain("references: 1");
			expect(unlinked.out).toContain("it was added from a file");
			expect(unlinked.out).toContain("is not linked to this project");
			await capcut(["link", draft, "--project", project]);
			const shown = await capcut(["show", draft, "--project", project]);
			expect(shown.out).toContain(`${referenceId} reference.mp4`);
			expect(shown.out).toContain("draft link:");
			expect(shown.out).toContain(`the sound of reference ${referenceId}`);
			expect(shown.out).toMatch(/\[sha256 [0-9a-f]{12}\]/);
			const json = JSON.parse(
				(await capcut(["show", draft, "--project", project, "--json"])).out,
			);
			expect(json.project.draft.sounds).toHaveLength(2);
			expect(json.project.references[0]).toMatchObject({
				id: referenceId,
				notes: 0,
			});
		},
		SLOW,
	);

	maybe(
		"the project's own undo takes the link back, and a record outlives a sound the draft dropped",
		async () => {
			const { project } = await projectWithReference("undo");
			const draft = fresh("undo");
			await capcut(["asset", "add", draft, "--audio", F.mine, "--at", "0s"]);
			await capcut(["link", draft, "--project", project]);
			expect(docOf(project).draft_links).toHaveLength(1);
			// the draft drops the sound (its history goes back); the project keeps the record
			expect((await capcut(["undo", draft])).code).toBe(0);
			await capcut(["link", draft, "--project", project]);
			expect(docOf(project).draft_links[0].sounds).toHaveLength(2);
			// the second link changed nothing, so one undo is the link itself
			expect((await cli(["--project", project, "undo"])).code).toBe(0);
			expect(docOf(project).draft_links).toBeUndefined();
		},
		SLOW,
	);

	maybe(
		"a control character in a sound's name never reaches the terminal (link, edit and show output)",
		async () => {
			const { project } = await projectWithReference("escape");
			const draft = fresh("escape");
			const evil = "evil\u001b[31mred\u0007bell";
			const edit = await capcut([
				"asset",
				"add",
				draft,
				"--audio",
				F.mine,
				"--at",
				"0s",
				"--name",
				evil,
				"--project",
				project,
			]);
			expect(edit.code, edit.err).toBe(0);
			const link = await capcut(["link", draft, "--project", project]);
			const show = await capcut(["show", draft, "--project", project]);
			for (const text of [edit.out, link.out, show.out]) {
				expect(text).not.toContain("\u001b");
				expect(text).not.toContain("\u0007");
			}
			expect(link.out).toContain("evil");
			expect(show.out).toContain("evil");
		},
		SLOW,
	);

	test("refusals: no project folder, no --project on link, --project on undo and on a command that has no draft to link", async () => {
		const draft = fresh("refuse");
		const notProject = await capcut(["link", draft, "--project", temp]);
		expect(notProject.code).not.toBe(0);
		expect(notProject.err + notProject.out).toContain("no document.json");
		const missing = await capcut(["link", draft]);
		expect(missing.code).not.toBe(0);
		expect(missing.err + missing.out).toContain("--project");
		const undo = await capcut(["undo", draft, "--project", temp]);
		expect(undo.code).not.toBe(0);
		const resources = await capcut(["resources", draft, "--project", temp]);
		expect(resources.code).not.toBe(0);
	});
});
