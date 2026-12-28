// `capcut import` and `capcut write` on a synthetic draft whose media are small made-up files (all values plainly fake).
import { afterAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	freshDraftIds,
	readDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import { primaryEntry } from "@fishcut/core/capcut/entries";
import { draftPath } from "@fishcut/core/capcut/readable-media";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { parseDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { PROGRAM_ROOT as REPO_ROOT } from "@fishcut/core/program-root";
import { datePrefix } from "@fishcut/core/protocol/project-folder";
import { importDraft, writeDraft } from "../src/capcut-draft.ts";
import { run } from "../src/cli.ts";
import { makeRealMedia } from "./capcut-media-fixtures.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-draft-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

// 425291ba9 (#1441): a remake of a shared donor gets fresh identity everywhere, preserving coincident or distinct source ids.
test("rewriting a donor remaps all three identity fields consistently on repeated copies", () => {
	const sourceIds = [
		"00000000-0010-4010-8010-000000000001",
		"00000000-0010-4010-8010-000000000002",
		"00000000-0010-4010-8010-000000000003",
	];
	const seen = new Set<string>(sourceIds);
	for (const assignments of [
		[0, 0, 0],
		[0, 0, 1],
		[0, 1, 0],
		[0, 1, 1],
		[0, 1, 2],
	]) {
		const ids = assignments.map((i) => sourceIds[i] as string);
		for (let copy = 0; copy < 2; copy++) {
			const dir = mkdtempSync(join(temp, "remake-identity-"));
			mkdirSync(join(dir, "Timelines", ids[1] as string), { recursive: true });
			writeFileSync(
				join(dir, "draft_meta_info.json"),
				JSON.stringify({ draft_id: ids[0] }),
			);
			writeFileSync(
				join(dir, "draft_info.json"),
				JSON.stringify({ id: ids[1] }),
			);
			writeFileSync(
				join(dir, "Timelines", "project.json"),
				JSON.stringify({ id: ids[2] }),
			);
			writeFileSync(join(dir, "refs.json"), JSON.stringify(ids));
			const words = `주제 ${ids[0]} 원문`;
			const backup = join(dir, "draft_info.json.bak");
			writeFileSync(backup, JSON.stringify({ id: ids[1], words }));

			const map = freshDraftIds(dir);
			expect(map.size).toBe(new Set(ids).size);
			expect(JSON.parse(readFileSync(backup, "utf8"))).toEqual({
				id: map.get(ids[1] as string),
				words,
			});
			for (const id of map.values()) {
				expect(seen.has(id)).toBe(false);
				seen.add(id);
			}
			expect(JSON.parse(readFileSync(join(dir, "refs.json"), "utf8"))).toEqual(
				ids.map((id) => map.get(id)),
			);
			expect(
				existsSync(join(dir, "Timelines", map.get(ids[1] as string) as string)),
			).toBe(true);
		}
	}
});

// the synthetic draft with its media pointed at fake files that exist
const mediaDir = join(temp, "media-src");
mkdirSync(mediaDir);
const real = makeRealMedia(mediaDir);
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(
		file,
		text
			.replaceAll("/synthetic-media/fake-clip-1.mp4", real.mp4)
			.replaceAll("/synthetic-media/fake-clip-2.mp4", real.mp4)
			.replaceAll("/synthetic-media/fake-music.mp3", real.wav),
		"utf8",
	);
}
const draft = join(src, "synthetic-basic");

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

describe("capcut import", () => {
	test("makes a project folder: a valid document.json, the media copied, the draft kept as the donor", async () => {
		const r = await cli(["capcut", "import", draft, "--out", join(temp, "p1")]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("segments=6");
		expect(r.out).toContain(
			"media_present=3 media_missing=0 media_rejected=0 copied=2",
		);
		const parsed = parseDocument(
			readFileSync(join(temp, "p1/document.json"), "utf8"),
			{ kinds: createDefaultKinds() },
		);
		expect(parsed.ok).toBe(true);
		const files = readdirSync(join(temp, "p1/media"));
		expect(files).toHaveLength(2);
		expect(existsSync(join(temp, "p1/capcut-source/draft_info.json"))).toBe(
			true,
		);
		if (parsed.ok) {
			const video = parsed.doc.assets.find((a) => a.kind === "video");
			expect(video?.source?.root).toBe("project");
			expect(existsSync(join(temp, "p1", video?.source?.path ?? "none"))).toBe(
				true,
			);
			expect(video?.source?.sha256).toMatch(/^[0-9a-f]{64}$/);
		}
	});

	test("render import checks reverse files in the draft root of the selected timeline", () => {
		const original = join(temp, "reverse-main-timeline");
		cpSync(draft, original, { recursive: true });
		const rootInfo = join(original, "draft_info.json");
		const rootBytes = readFileSync(rootInfo);
		const selected = readDraftFolder(original).timelinePath;
		expect(selected).toStartWith("Timelines/");
		const timeline = join(original, selected);
		const info = JSON.parse(readFileSync(timeline, "utf8"));
		const present = "reversed.mp4";
		copyFileSync(real.mp4, join(original, present));
		copyFileSync(real.mp4, join(temp, "escape.mp4"));
		// 5ffad6edf: each depth is relative to the outer draft, even when the selected
		// timeline lives under Timelines/<id>. Import and classification must agree.
		const nested = Array.from({ length: 3 }, (_, i) =>
			join(...Array.from({ length: i + 1 }, (_, k) => `assets-${k}`), present),
		);
		for (const name of nested) {
			mkdirSync(join(original, name, ".."), { recursive: true });
			copyFileSync(real.mp4, join(original, name));
		}
		const cases = [
			...[present, ...nested].map((file) => ({
				file,
				class: "local-cache",
				present: true,
			})),
			{ file: "absent.mp4", class: "not-supported", present: false },
			{ file: "../escape.mp4", class: "not-supported", present: false },
		];
		for (const [i, sample] of cases.entries()) {
			const segment = info.tracks[0].segments[0];
			segment.reverse = true;
			const video = primaryEntry(info, segment, "videos");
			if (!video) throw new Error("synthetic video entry is missing");
			video.has_audio = false;
			video.reverse_path = draftPath(sample.file);
			const timelineBytes = JSON.stringify(info);
			writeFileSync(timeline, timelineBytes);

			const imported = importDraft(
				original,
				join(temp, `reverse-project-${i}`),
				true,
			);
			expect(
				imported.resources?.records.filter((r) => r.role === "reverse_path"),
			).toEqual([
				expect.objectContaining({
					id: video.id,
					feature: "reverse",
					class: sample.class,
					present: sample.present,
				}),
			]);
			expect(
				imported.notDrawn.some(
					(n) => n.id === segment.id && n.what.includes("reverse"),
				),
			).toBe(!sample.present);
			expect(readFileSync(rootInfo)).toEqual(rootBytes);
			expect(readFileSync(timeline, "utf8")).toBe(timelineBytes);
		}
		expect(readFileSync(join(original, present))).toEqual(
			readFileSync(real.mp4),
		);
	});

	test("refuses a folder that already has files and a folder that is not a draft", async () => {
		const full = await cli([
			"capcut",
			"import",
			draft,
			"--out",
			join(temp, "p1"),
		]);
		expect(full.code).not.toBe(0);
		expect(full.err + full.out).toContain("new or empty");
		const bad = await cli([
			"capcut",
			"import",
			join(temp, "media-src"),
			"--out",
			join(temp, "p-bad"),
		]);
		expect(bad.code).not.toBe(0);
		expect(bad.err + bad.out).toContain("not a CapCut draft folder");
	});

	test("media the draft names that is not on this Mac comes in as kind capcut", async () => {
		const gone = join(temp, "gone");
		for (const [rel, text] of Object.entries(syntheticDrafts())) {
			const file = join(gone, rel);
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, text, "utf8");
		}
		const r = await cli([
			"capcut",
			"import",
			join(gone, "synthetic-basic"),
			"--out",
			join(temp, "p-gone"),
			"--json",
		]);
		const j = JSON.parse(r.out) as {
			byKind: Record<string, number>;
			mediaMissing: number;
		};
		expect(j.mediaMissing).toBe(3);
		expect(j.byKind.video).toBeUndefined();
		// the sticker and the missing media; the filter track's 조각 is an adjustment layer now
		expect(j.byKind.capcut).toBe(4);
		expect(j.byKind.adjustment).toBe(1);
	});
});

describe("capcut write", () => {
	test("an unedited project writes the draft back byte for byte, except the meta's name and path", async () => {
		const out = join(temp, "fishcut-test-copy");
		const r = await cli(["capcut", "write", join(temp, "p1"), "--out", out]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("wrote ");
		for (const f of readdirSync(draft, {
			recursive: true,
			withFileTypes: true,
		})) {
			if (!f.isFile()) continue;
			const rel = join(f.parentPath.slice(draft.length), f.name);
			const a = readFileSync(join(draft, rel));
			const b = readFileSync(join(out, rel));
			if (rel.endsWith("draft_meta_info.json")) {
				expect(b.toString()).toContain('"draft_name":"fishcut-test-copy"');
				expect(b.toString()).toContain(JSON.stringify(out));
			} else expect(b.equals(a)).toBe(true);
		}
	});

	test("--name sets the draft name; an existing draft and CapCut's own folder are refused", async () => {
		const out = join(temp, "fishcut-test-named");
		const r = await cli([
			"capcut",
			"write",
			join(temp, "p1"),
			"--out",
			out,
			"--name",
			"fishcut-test-named",
		]);
		expect(r.code).toBe(0);
		expect(readFileSync(join(out, "draft_meta_info.json"), "utf8")).toContain(
			'"draft_name":"fishcut-test-named"',
		);
		const again = await cli([
			"capcut",
			"write",
			join(temp, "p1"),
			"--out",
			out,
		]);
		expect(again.code).not.toBe(0);
		const capcut = join(
			temp,
			"Movies/CapCut/User Data/Projects/com.lveditor.draft/mine",
		);
		const inside = await cli([
			"capcut",
			"write",
			join(temp, "p1"),
			"--out",
			capcut,
		]);
		expect(inside.code).not.toBe(0);
		expect(inside.err + inside.out).toContain("fishcut-test-");
		expect(existsSync(capcut)).toBe(false);
	});

	test("writing to the CapCut projects folder creates dated, independently editable versions", async () => {
		const root = join(temp, "versions", "com.lveditor.draft");
		mkdirSync(root, { recursive: true });
		const args = [
			"capcut",
			"write",
			join(temp, "p1"),
			"--out",
			root,
			"--name",
			"영상 주제",
			"--json",
		];
		const first = await cli(args);
		expect(first.code).toBe(0);
		const one = JSON.parse(first.out);
		expect(one.name).toBe(`fishcut-${datePrefix(new Date())}-영상-주제`);
		expect(one.draft).toBe(join(root, one.name));
		const info = (dir: string) =>
			JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8"));
		const firstId = info(one.draft).id;
		expect(firstId).not.toBe(info(draft).id);
		const second = await cli(args);
		expect(second.code).toBe(0);
		const two = JSON.parse(second.out);
		expect(two.draft).toBe(`${one.draft}-v2`);
		expect(info(two.draft).id).not.toBe(firstId);
		expect(info(one.draft).id).toBe(firstId);
		const explicitTarget = join(root, "fishcut-261204-별도-편집");
		const explicit = await cli([
			"capcut",
			"write",
			join(temp, "p1"),
			"--out",
			explicitTarget,
			"--name",
			"other name",
			"--json",
		]);
		expect(explicit.code).toBe(0);
		const meta = JSON.parse(
			readFileSync(join(explicitTarget, "draft_meta_info.json"), "utf8"),
		);
		expect(JSON.parse(explicit.out).name).toBe(basename(explicitTarget));
		expect(meta.draft_name).toBe(basename(explicitTarget));
		expect(
			(await cli(["capcut", "write", join(temp, "p1"), "--out", one.draft]))
				.code,
		).not.toBe(0);
	});

	test("two projects made from one shared shape with freshId write two drafts with their own ids that sit in one folder and read back (#1441)", async () => {
		const donor = join(
			REPO_ROOT,
			"packages/core/capcut/fixtures/synthetic-empty",
		);
		const shared = join(temp, "shared-drafts");
		const ids = (dir: string) => {
			const meta = JSON.parse(
				readFileSync(join(dir, "draft_meta_info.json"), "utf8"),
			);
			const info = JSON.parse(
				readFileSync(join(dir, "draft_info.json"), "utf8"),
			);
			const project = JSON.parse(
				readFileSync(join(dir, "Timelines", "project.json"), "utf8"),
			);
			return {
				draft: meta.draft_id as string,
				timeline: info.id as string,
				project: project.id as string,
				main: project.main_timeline_id as string,
			};
		};
		const donorIds = ids(donor);
		const made = ["a", "b"].map((n) => {
			const p = join(temp, `fresh-${n}`);
			importDraft(donor, p, false, { freshId: true, name: `fresh ${n}` });
			const out = join(shared, `fishcut-test-fresh-${n}`);
			const r = writeDraft(p, out);
			const got = ids(r.draft);
			// the timeline folder follows its id; every reference to it moved too
			expect(existsSync(join(r.draft, "Timelines", got.timeline))).toBe(true);
			expect(got.main).toBe(got.timeline);
			expect(readDraftFolder(r.draft).timelinePath).toBe(
				`Timelines/${got.timeline}/draft_info.json`,
			);
			const doc = JSON.parse(readFileSync(join(p, "document.json"), "utf8"));
			return { got, doc: doc.id as string, out };
		});
		const [a, b] = made as [(typeof made)[0], (typeof made)[0]];
		for (const k of ["draft", "timeline", "project"] as const) {
			expect(a.got[k]).not.toBe(donorIds[k]);
			expect(b.got[k]).not.toBe(donorIds[k]);
			expect(a.got[k]).not.toBe(b.got[k]);
		}
		expect(a.doc).not.toBe(b.doc);
		// both drafts in one folder import again, each on its own
		for (const m of made) {
			const back = join(temp, `back-${basename(m.out)}`);
			expect(importDraft(m.out, back).segments).toBe(0);
		}
		// the donor itself is untouched
		expect(ids(donor)).toEqual(donorIds);
	});

	test("a folder that is not an imported project is refused", async () => {
		const r = await cli([
			"capcut",
			"write",
			join(temp, "media-src"),
			"--out",
			join(temp, "fishcut-test-none"),
		]);
		expect(r.code).not.toBe(0);
	});
});
