// File names built from outside data (sfx-sources.ts, sfx-match.ts): reduced to [a-z0-9_-], and every path checked to
// stay inside its folder. Hostile inputs: `../`, `/`, absolute paths, control characters, NUL, very long names.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { insideDir, safeExt, safeJoin, safeName } from "./safe-name.ts";
import {
	aiFile,
	aiSource,
	capcutCacheSounds,
	localKitSource,
	onlineSource,
} from "./sfx-sources.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fishcutsafe."));
	temps.push(d);
	return d;
};
const HOSTILE = [
	"../../etc/passwd",
	"/etc/passwd",
	"..",
	".",
	"a/../../b",
	"a\\..\\b",
	"pop\0.wav",
	"pop\n\r\t\x1b[31m",
	"한글/../x",
	"",
	"x".repeat(5000),
	"~/.ssh/id_rsa",
	"C:\\Windows",
];
const ctx = () => ({ workDir: temp() }) as never;
const ev = (type: string) =>
	[
		{ index: 0, at_us: 0, duration_us: 1, type, level_db: -10, evidence: [] },
	] as never;

describe("safeName / safeExt / insideDir", () => {
	// a3ce446f7 (#1435): distinct synthetic sound labels keep distinct reusable output filenames.
	test("generated sound names preserve the identity of short and long multilingual labels", () => {
		const dir = join(tmpdir(), "sound-label-example");
		const filenames = new Set<string>();
		for (const prefix of ["pop", "팝", "café", "pop".repeat(20)]) {
			for (const suffix of ["One", "one!", "two", "TWO"]) {
				const label = `${prefix} ${suffix}`;
				const file = aiFile(dir, label);
				expect(aiFile(dir, label)).toBe(file);
				expect(basename(file)).toMatch(/^generated_[a-z0-9_-]+\.wav$/);
				expect(filenames.has(file), label).toBe(false);
				filenames.add(file);
			}
		}
	});
	test("only [a-z0-9_-] survives, always non-empty, bounded, and distinct inputs stay distinct", () => {
		for (const h of HOSTILE) {
			const n = safeName(h);
			expect(n).toMatch(/^[a-z0-9_-]{1,60}$/);
		}
		expect(safeName("pop")).toBe("pop");
		expect(safeName("a/b")).not.toBe(safeName("a_b"));
		expect(safeName("../x")).not.toContain(".");
	});
	test("extensions from outside data fall back unless plain", () => {
		expect(safeExt("wav", "mp3")).toBe("wav");
		expect(safeExt(".OGG", "mp3")).toBe("ogg");
		for (const bad of ["../x", "mp3/../../x", "a\0b", "", null, "toolongext"])
			expect(safeExt(bad, "mp3")).toBe("mp3");
	});
	test("insideDir refuses escapes, the folder itself and absolute paths", () => {
		const d = temp();
		expect(insideDir(d, join(d, "a.wav"))).toBe(join(resolve(d), "a.wav"));
		for (const bad of [
			join(d, "..", "x"),
			`${d}/../x`,
			d,
			"/etc/passwd",
			`${d}-sibling/x`,
		])
			expect(() => insideDir(d, bad)).toThrow();
		expect(() => safeJoin(d, "../x.wav")).toThrow();
		expect(() => safeJoin(d, "/etc/passwd")).toThrow();
	});
});

describe("generated sounds: the event type names a file", () => {
	test("aiFile keeps every hostile type inside the folder with a safe name", () => {
		const d = temp();
		for (const h of HOSTILE) {
			const f = aiFile(d, h);
			expect(resolve(f, "..")).toBe(resolve(d));
			expect(basename(f)).toMatch(/^generated_[a-z0-9_-]+\.wav$/);
		}
	});
	test("aiSource writes only inside its folder for hostile types", async () => {
		const parent = temp();
		const dir = join(parent, "assets");
		const written: string[] = [];
		const src = aiSource({
			unavailable: null,
			dir,
			label: "x",
			async generate(_p, out) {
				written.push(out);
				writeFileSync(out, "w");
			},
		});
		const offer = await src.offer(
			[...ev("../../escape"), ...ev("/tmp/abs"), ...ev("a\0b\nc")] as never,
			ctx(),
		);
		expect(offer.status).toBe("ok");
		expect(written.length).toBe(3);
		for (const w of written) expect(resolve(w, "..")).toBe(resolve(dir));
		expect(readdirSync(parent)).toEqual(["assets"]);
		expect(existsSync(join(parent, "escape.wav"))).toBe(false);
	});
});

describe("online sounds: ids, titles and file types come from Freesound and Openverse", () => {
	test("previews and the whole file stay in their folders whatever the item says", async () => {
		const parent = temp();
		const item = (id: string, file_type: string | null) => ({
			id,
			title: "../../evil/title",
			duration_ms: 300,
			file_type,
			source_url: "https://example.test",
			attribution_text: "",
			license: { id: "CC0-1.0", label: "CC0" },
		});
		const items = [
			item("../../x", "../../../etc/cron.d/pwn"),
			item("/abs/path", "mp3/../../.."),
			item("a\0b\nc", "wav"),
		];
		const fetchedTo: string[] = [];
		const search = {
			async search() {
				return { items, page: 1, page_count: 1, total: 3, dropped: 0 };
			},
			async preview() {
				return { bytes: new Uint8Array([1]), type: "audio/../x" };
			},
			async fetch(_it: unknown, out: string) {
				fetchedTo.push(out);
				writeFileSync(out, "full");
				return { path: out, bytes: 4, record: {} };
			},
		};
		const src = onlineSource({
			providers: [{ id: "openverse", search: search as never }],
			dir: join(parent, "previews"),
		});
		const offer = await src.offer(ev("pop"), ctx());
		expect(offer.candidates.length).toBe(3);
		for (const c of offer.candidates) {
			expect(resolve(c.file, "..")).toBe(join(resolve(parent), "previews"));
			expect(basename(c.file)).toMatch(/^[a-f0-9]{16}\.(mp3|wav|ogg)$/);
			const whole = await src.materialize?.(c, join(parent, "assets"), ctx());
			expect(resolve(whole?.file ?? "", "..")).toBe(
				join(resolve(parent), "assets"),
			);
		}
		for (const f of fetchedTo)
			expect(basename(f)).toMatch(/^[a-f0-9]{16}\.[a-z0-9]{1,5}$/);
		expect(readdirSync(parent).sort()).toEqual(["assets", "previews"]);
	});
});

describe("CapCut cache: resource names come from drafts", () => {
	test("a draft that names `..`, a path, a hidden or a control-character file offers nothing outside the cache", () => {
		const root = temp();
		const cache = join(root, "Cache", "music");
		mkdirSync(cache, { recursive: true });
		writeFileSync(join(cache, "good.mp3"), "x");
		writeFileSync(join(root, "secret.mp3"), "outside");
		const draft = join(root, "Projects", "com.lveditor.draft", "d1");
		mkdirSync(draft, { recursive: true });
		const audio = (path: string, name: string) => ({
			type: "sound",
			name,
			path,
			effect_id: "../../e",
			duration: 1,
		});
		writeFileSync(
			join(draft, "draft_info.json"),
			JSON.stringify({
				materials: {
					audios: [
						audio("/x/Cache/music/..", "dotdot"),
						audio("/x/Cache/music/../secret.mp3", "up"),
						audio("/x/Cache/music/.hidden.mp3", "hidden"),
						audio("/x/Cache/music/a\nb.mp3", "ctl"),
						audio("/x/Cache/music/good.mp3", "good"),
					],
				},
			}),
		);
		const sounds = capcutCacheSounds({ userData: root });
		for (const s of sounds) expect(resolve(s.file, "..")).toBe(resolve(cache));
		expect(sounds.map((s) => basename(s.file))).toEqual(["good.mp3"]);
	});
});

describe("library and kit: relative paths come from index files", () => {
	test("a library index row that points outside its folder is not offered", async () => {
		const root = temp();
		const lib = join(root, "audio");
		mkdirSync(lib);
		writeFileSync(join(root, "outside.wav"), "o");
		writeFileSync(join(root, "audio", "inside.wav"), "i");
		const row = (id: string, path: string) =>
			JSON.stringify({ id, kind: "sfx", path, name: id });
		writeFileSync(
			join(lib, "index.jsonl"),
			[
				row("up", "../../outside.wav"),
				row("abs", join(root, "outside.wav")),
				row("ok", "audio/inside.wav"),
			].join("\n"),
		);
		const offer = await localKitSource({
			manifest: null,
			libraryDirs: [lib],
		}).offer([], ctx());
		expect(offer.candidates.map((c) => c.id)).toEqual(["lib:ok"]);
	});
	test("a kit manifest path that climbs out is not offered", async () => {
		const root = temp();
		const kit = join(root, "kit");
		mkdirSync(kit);
		writeFileSync(join(root, "outside.wav"), "o");
		writeFileSync(
			join(kit, "manifest.jsonl"),
			JSON.stringify({ id: "up", path: "../outside.wav", sha256: "x" }),
		);
		const offer = await localKitSource({
			manifest: join(kit, "manifest.jsonl"),
			libraryDirs: [],
		}).offer([], ctx());
		expect(offer.candidates).toEqual([]);
	});
});
