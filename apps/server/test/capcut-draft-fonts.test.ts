// A CapCut draft opened in the daemon is drawn in the fonts its texts name (#2712): the project keeps the font files,
// the document names them, an edit leaves the draft's font fields alone, and a project of an older build catches up.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
	copyFileSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { draftProjectDir } from "@fishcut/core/capcut/draft-sync";
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { Asset, VideoDocument } from "@fishcut/core/document";
import { LIBRARY_FONTS } from "@fishcut/core/library";
import { Daemon } from "../src/daemon.ts";
import { pageText } from "../src/text-layout.ts";

const SLOW = 60_000;
// OFL fixture with the letters of "Hello 안녕 반가워요" only: "강" is not in it
const FIXTURE = join(import.meta.dir, "fixtures/fonts/GowunDodumSubset.ttf");
const WORDS = "안녕 Hello";

let root: string;
/** What stands for CapCut's font folder: the only place besides the system folders a draft's font is read from. */
let fonts: string;
let font: string;
let daemon: Daemon;
let n = 0;
const priorRoots = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
const priorProjects = process.env.FISHCUT_PROJECTS_DIR;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };
async function local(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-fonts.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "projects");
	fonts = join(root, "Fonts");
	font = join(fonts, "Fake.ttf");
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = fonts;
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: async () => [],
	});
	daemon.start();
});
beforeEach(() => {
	mkdirSync(fonts, { recursive: true });
	copyFileSync(FIXTURE, font);
});
afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
	for (const [name, value] of [
		["FISHCUT_CAPCUT_CACHE_ROOTS", priorRoots],
		["FISHCUT_PROJECTS_DIR", priorProjects],
	] as const)
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
});

/** A synthetic draft whose first text says `WORDS` in the font file `path`. */
function freshDraft(path = font): string {
	const draft = join(root, "drafts", `fishcut-test-fonts-${n++}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const [folder, ...rest] = rel.split("/");
		if (folder !== "synthetic-basic") continue;
		const file = join(draft, ...rest);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text);
	}
	const timeline = join(draft, readDraftFolder(draft).timelinePath);
	const info = JSON.parse(readFileSync(timeline, "utf8"));
	const entry = entriesOf(info, "texts")[0] as { [k: string]: unknown };
	entry.font_path = path;
	entry.line_spacing = 0.1;
	entry.content = JSON.stringify({
		text: WORDS,
		styles: [
			{ range: [0, [...WORDS].length], size: 6, font: { path, id: "" } },
		],
	});
	writeFileSync(timeline, JSON.stringify(info));
	return draft;
}

/** The first text entry of the draft on disk. */
function entryOf(draft: string): { [k: string]: unknown } {
	const at = readDraftFolder(draft);
	const info = JSON.parse(readFileSync(join(draft, at.timelinePath), "utf8"));
	return entriesOf(info, "texts")[0] as { [k: string]: unknown };
}

async function open(draft: string) {
	const r = await local("/api/capcut/draft-project", { draft, source: draft });
	expect(r.body.error).toBeUndefined();
	const id = r.body.project.id as string;
	const at = `/api/projects/${id}`;
	const dir = draftProjectDir(join(root, "data"), draft);
	const doc = async () => (await local(at)).body.doc as VideoDocument;
	const textOf = (d: VideoDocument) => {
		const asset = d.assets.find((a) => a.kind === "text") as Asset;
		const segment = d.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.asset_id === asset.id) as { id: string };
		return { asset, segment: segment.id };
	};
	const { segment } = textOf(await doc());
	return {
		at,
		dir,
		doc,
		text: async () => textOf(await doc()).asset,
		/** The font files the page draws the text of the document with. */
		drawn: async () => pageText({ dir }, await doc()).fonts.map((f) => f.file),
		send: (type: string, params: object) =>
			local(`${at}/apply`, {
				commands: [{ type, params: { segment_id: segment, ...params } }],
			}),
		say: (text: string) =>
			local(`${at}/apply`, {
				commands: [
					{ type: "text.set_content", params: { segment_id: segment, text } },
				],
			}),
		close: () => local(`${at}/close`, {}),
	};
}

const KEPT = "fonts/GowunDodum-Regular.ttf";
const NAMES = { font_family: "GowunDodum", font_weight: 400 };
const DEFAULT = { font_family: "Pretendard", font_weight: 700 };

test(
	"a draft's text is drawn in the font file it names, from the project's own copy",
	async () => {
		const p = await open(freshDraft());
		expect((await p.text()).props).toMatchObject(NAMES);
		expect(lstatSync(join(p.dir, KEPT)).isFile()).toBe(true);
		expect(await p.drawn()).toEqual([join(p.dir, KEPT)]);
		// a font that is not on this Mac, or that the draft names outside CapCut's and the system's folders
		const outside = join(root, "elsewhere.ttf");
		copyFileSync(FIXTURE, outside);
		for (const path of [join(fonts, "gone.ttf"), outside]) {
			const other = await open(freshDraft(path));
			expect((await other.text()).props).toMatchObject(DEFAULT);
			expect((await other.drawn())[0]).toStartWith(LIBRARY_FONTS);
			await other.close();
		}
		await p.close();
	},
	SLOW,
);

test(
	"an edit is written and leaves the text's CapCut entry as it was, but for the words",
	async () => {
		const draft = freshDraft();
		const before = entryOf(draft);
		const p = await open(draft);
		const moved = await p.send("segment.set_transform", {
			props: { opacity: 0.5 },
		});
		expect(moved.status).toBe(200);
		expect(entryOf(draft)).toEqual(before);
		expect((await p.say("Hello")).status).toBe(200);
		expect((await p.text()).props).toMatchObject(NAMES);
		// "강" is not in the font: the whole text is drawn in the default font, and the draft keeps its own
		expect((await p.say("강 Hello")).status).toBe(200);
		expect((await p.text()).props).toMatchObject(DEFAULT);
		expect((await p.drawn())[0]).toStartWith(LIBRARY_FONTS);
		expect(
			(await p.send("segment.set_transform", { props: { opacity: 1 } })).status,
		).toBe(200);
		expect((await p.say(WORDS)).status).toBe(200);
		expect(await p.drawn()).toEqual([join(p.dir, KEPT)]);
		expect(entryOf(draft)).toEqual(before);
		for (let i = 0; i < 5; i++)
			expect((await local(`${p.at}/undo`, {})).status).toBe(200);
		expect(entryOf(draft)).toEqual(before);
		await p.close();
	},
	SLOW,
);

test(
	"another font file: the names follow it, the line spacing in the draft stays",
	async () => {
		const other = join(fonts, "Other.otf");
		copyFileSync(join(LIBRARY_FONTS, "Pretendard-SemiBold.otf"), other);
		const draft = freshDraft();
		const p = await open(draft);
		const r = await p.send("text.set_style", { props: { font_file: other } });
		expect(r.body.error).toBeUndefined();
		expect((await p.text()).props).toMatchObject({
			font_family: "Pretendard",
			font_weight: 600,
		});
		expect(await p.drawn()).toEqual([
			join(p.dir, "fonts/Pretendard-SemiBold.otf"),
		]);
		expect(entryOf(draft)).toMatchObject({
			font_path: other,
			line_spacing: 0.1,
		});
		await p.close();
	},
	SLOW,
);

test(
	"a font picked by name has no place in CapCut's draft: refused, nothing changed",
	async () => {
		const draft = freshDraft();
		const p = await open(draft);
		const before = entryOf(draft);
		for (const props of [DEFAULT, { font_family: "SomeFont" }]) {
			const r = await p.send("text.set_style", { props });
			expect(r.status).toBe(409);
			expect(r.body.error.code).toBe("draft_unsupported");
			expect(r.body.error.message).toContain("text font");
		}
		expect((await p.text()).props).toMatchObject(NAMES);
		expect(entryOf(draft)).toEqual(before);
		await p.close();
	},
	SLOW,
);

test(
	"a project made before its fonts were read catches up when it is opened again, its undo too",
	async () => {
		const draft = freshDraft();
		// what an older build left: the font not looked up, and an edit in the history
		rmSync(font);
		const old = await open(draft);
		expect((await old.text()).props).toMatchObject(DEFAULT);
		await old.send("text.set_style", { props: { line_height: 1.5 } });
		await old.say("Hello");
		const spacing = entryOf(draft).line_spacing;
		await old.close();

		copyFileSync(FIXTURE, font);
		const p = await open(draft);
		expect((await p.text()).props).toMatchObject({ ...NAMES, text: "Hello" });
		expect(await p.drawn()).toEqual([join(p.dir, KEPT)]);
		await p.send("segment.set_transform", { props: { opacity: 0.5 } });
		expect(entryOf(draft).line_spacing).toBe(spacing);
		for (let i = 0; i < 3; i++) {
			const r = await local(`${p.at}/undo`, {});
			expect(r.body.error).toBeUndefined();
		}
		expect((await p.text()).props).toMatchObject({ ...NAMES, text: WORDS });
		expect(entryOf(draft).line_spacing).toBe(0.1);
		await p.close();
	},
	SLOW,
);

test(
	"a font that leaves this Mac stays drawn from the project's copy, and edits go on",
	async () => {
		const draft = freshDraft();
		const before = entryOf(draft);
		const p = await open(draft);
		rmSync(font);
		expect(
			(await p.send("segment.set_transform", { props: { opacity: 0.5 } }))
				.status,
		).toBe(200);
		expect(entryOf(draft)).toEqual(before);
		await p.close();
		const again = await open(draft);
		expect((await again.text()).props).toMatchObject(NAMES);
		expect(await again.drawn()).toEqual([join(again.dir, KEPT)]);
		expect((await again.say("Hello")).status).toBe(200);
		// a font the project happens to keep is still not one CapCut's draft can be given by name
		copyFileSync(
			join(LIBRARY_FONTS, "Pretendard-SemiBold.otf"),
			join(again.dir, "fonts/Pretendard-SemiBold.otf"),
		);
		const picked = await again.send("text.set_style", {
			props: { font_family: "Pretendard", font_weight: 600 },
		});
		expect(picked.status).toBe(409);
		expect(entryOf(draft)).toMatchObject({
			font_path: before.font_path,
			line_spacing: before.line_spacing,
		});
		await again.close();
	},
	SLOW,
);
