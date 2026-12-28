import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mediaByStat } from "./draft/draft-sync.ts";
import {
	capcutCanRead,
	draftPath,
	MEDIA_DIR,
	mustCopyIn,
	PLACEHOLDER_ID,
	readableRoots,
} from "./readable-media.ts";

const made: string[] = [];
const tmp = (): string => {
	const d = mkdtempSync(join(tmpdir(), "fishcut-readable-"));
	made.push(d);
	return d;
};
afterEach(() => {
	for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

// #1294 (90591d25f): reachable media stays in place; media in an unrelated regular folder is copied in.
test("generated media roots and draft subfolders select the copy policy on normal paths", () => {
	const root = tmp();
	const directories = ["movies", "library", "other", "draft"].map((dir) =>
		join(root, dir),
	);
	const draft = directories[3] as string;
	for (const dir of directories) mkdirSync(dir);
	for (const [index, dir] of directories.entries()) {
		const file = join(dir, `클립 ${index}.mp4`);
		writeFileSync(file, "sample");
		for (let mask = 0; mask < 8; mask++) {
			const accessible = directories
				.slice(0, 3)
				.filter((_, i) => (mask & (1 << i)) !== 0);
			expect(mustCopyIn(file, draft, accessible)).toBe(
				dir !== draft && !accessible.includes(dir),
			);
		}
	}
});

// #1309 (3dbda5b05): the edit resolver uses the same registered media policy on ordinary synthetic filenames.
test("the edit resolver distinguishes media, other file types and missing files across generated paths", () => {
	const base = tmp();
	for (const [ext, kind] of [
		["wav", "audio"],
		["mp4", "video"],
	] as const) {
		for (let i = 0; i < 4; i++) {
			const name = `sample ${i}`;
			const common = { draftRoot: base, name, kind };
			const path = join(base, `${name}.${ext}`);
			expect(mediaByStat({ ...common, path })).toBeUndefined();
			writeFileSync(path, Buffer.alloc(3 + i, 12));
			expect(mediaByStat({ ...common, path })).toMatchObject({ bytes: 3 + i });
			const other = join(base, `${name}.txt`);
			writeFileSync(other, "notes");
			expect(mediaByStat({ ...common, path: other })).toMatchObject({
				rejected: expect.stringContaining("extension"),
			});
		}
	}
});

describe("where CapCut can read media (#1294)", () => {
	test("a file inside a draft is named with CapCut's placeholder form", () => {
		expect(draftPath(`${MEDIA_DIR}/a.mp4`)).toBe(
			`##_draftpath_placeholder_${PLACEHOLDER_ID}_##/Resources/fishcut-media/a.mp4`,
		);
		expect(PLACEHOLDER_ID).toMatch(/^[0-9A-F-]{36}$/);
	});

	test("the readable roots are ~/Movies by default", () => {
		const prev = process.env.FISHCUT_CAPCUT_READABLE_ROOTS;
		// other test files in the same run set it
		delete process.env.FISHCUT_CAPCUT_READABLE_ROOTS;
		try {
			const fakeHome = tmp();
			expect(readableRoots(fakeHome)).toEqual([join(fakeHome, "Movies")]);
		} finally {
			if (prev !== undefined) process.env.FISHCUT_CAPCUT_READABLE_ROOTS = prev;
		}
	});

	test("a file under a readable root is read in place; one outside is copied in", () => {
		const movies = tmp();
		const elsewhere = tmp();
		const draft = join(movies, "draft");
		mkdirSync(draft);
		const inMovies = join(movies, "clip.mp4");
		const outside = join(elsewhere, "clip.mp4");
		writeFileSync(inMovies, "x");
		writeFileSync(outside, "x");
		const roots = [movies];
		expect(capcutCanRead(inMovies, roots)).toBe(true);
		expect(capcutCanRead(outside, roots)).toBe(false);
		expect(mustCopyIn(inMovies, draft, roots)).toBe(false);
		expect(mustCopyIn(outside, draft, roots)).toBe(true);
	});

	test("a file already in the draft folder is not copied again, even when the draft is outside the roots", () => {
		const elsewhere = tmp();
		const draft = join(elsewhere, "draft");
		mkdirSync(join(draft, MEDIA_DIR), { recursive: true });
		const f = join(draft, MEDIA_DIR, "a.mp4");
		writeFileSync(f, "x");
		expect(mustCopyIn(f, draft, [])).toBe(false);
	});

	test("a link inside a readable root to a file outside it still counts as outside", () => {
		const movies = tmp();
		const elsewhere = tmp();
		const target = join(elsewhere, "real.mp4");
		writeFileSync(target, "x");
		const link = join(movies, "link.mp4");
		symlinkSync(target, link);
		expect(capcutCanRead(link, [movies])).toBe(false);
		expect(mustCopyIn(link, join(movies, "draft"), [movies])).toBe(true);
	});

	test("FISHCUT_CAPCUT_READABLE_ROOTS replaces the roots", () => {
		const prev = process.env.FISHCUT_CAPCUT_READABLE_ROOTS;
		process.env.FISHCUT_CAPCUT_READABLE_ROOTS = "/a:/b";
		try {
			expect(readableRoots(tmp())).toEqual(["/a", "/b"]);
		} finally {
			if (prev === undefined) delete process.env.FISHCUT_CAPCUT_READABLE_ROOTS;
			else process.env.FISHCUT_CAPCUT_READABLE_ROOTS = prev;
		}
	});
});
