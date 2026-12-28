import { expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { Planner } from "@fishcut/core/planner";
import { compoundDocument } from "../../../packages/core/test/fixtures/compound-document.ts";
import { fourSplitDocument } from "../../../packages/core/test/fixtures/four-split.ts";
import { fontDirs, LIBRARY_FONTS } from "../src/export/fonts.ts";
import { textTable } from "../src/export/render.ts";
import { fontVersion, pageText } from "../src/text-layout.ts";

function exhaustive(project: { dir: string }, doc: VideoDocument) {
	const result = textTable(
		doc,
		fontDirs(project.dir),
		Array.from({ length: new Planner(doc).frames }, (_, k) => k),
	);
	return {
		...result,
		fonts: result.fonts.map((f) => ({ ...f, version: fontVersion(f.file) })),
	};
}

test("a video edit reuses the full text table; layout changes and undo match an exhaustive pass", () => {
	const project = { dir: tmpdir() };
	const doc = fourSplitDocument();
	const before = pageText(project, doc);
	expect(before).toEqual(exhaustive(project, doc));
	const changedVideo = {
		...doc,
		tracks: doc.tracks.map((track, i) =>
			i === 0 ? { ...track, hidden: true } : track,
		),
	};
	expect(pageText(project, changedVideo)).toBe(before);
	expect(before).toEqual(exhaustive(project, changedVideo));
	const changedText = {
		...doc,
		assets: doc.assets.map((a) =>
			a.kind === "text" ? { ...a, props: { ...a.props, text: "바꾼 글" } } : a,
		),
	};
	const hidden = {
		...doc,
		tracks: doc.tracks.map((t) =>
			t.segments.some((s) => s.kind === "text") ? { ...t, hidden: true } : t,
		),
	};
	const faded = {
		...doc,
		tracks: doc.tracks.map((t) =>
			t.segments.some((s) => s.kind === "text")
				? {
						...t,
						segments: t.segments.map((s) => ({
							...s,
							props: { ...s.props, opacity: 0 },
							keyframes: {
								opacity: [
									{ at_us: 0, value: 0, interp: "hold" as const },
									{ at_us: 300000, value: 1, interp: "hold" as const },
								],
							},
						})),
					}
				: t,
		),
	};
	const resized = { ...doc, canvas: { ...doc.canvas, width: 720 } };
	const placeholder = {
		...doc,
		assets: doc.assets.map((a) =>
			a.kind === "text"
				? {
						...a,
						kind: "placeholder",
						props: { label: "생성 중", progress: 0.5 },
					}
				: a,
		),
	};
	for (const revision of [
		changedText,
		hidden,
		faded,
		resized,
		placeholder,
		doc,
	])
		expect(pageText(project, revision)).toEqual(exhaustive(project, revision));
	expect(
		Object.keys(pageText(project, placeholder).table).length,
	).toBeGreaterThan(0);
});

test("the full document owns compound layout and the outer crop and speed choose inner frames", () => {
	const project = { dir: tmpdir() };
	const doc = compoundDocument();
	const before = pageText(project, doc);
	expect(before).toEqual(exhaustive(project, doc));
	const changed = {
		...doc,
		assets: doc.assets.map((a) =>
			a.kind === "text"
				? { ...a, props: { ...a.props, text: "새 안쪽 자막" } }
				: a,
		),
	};
	const after = pageText(project, changed);
	expect(after).toEqual(exhaustive(project, changed));
	expect(after.table).not.toEqual(before.table);
	const cropped: VideoDocument = {
		...changed,
		tracks: changed.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({
				...s,
				duration_us: 500_000,
				source: { in_us: 3_000_000, out_us: 4_000_000 },
			})),
		})),
	};
	expect(pageText(project, cropped)).toEqual(exhaustive(project, cropped));
	expect(pageText(project, cropped).table).toEqual({});
});

test("two projects can share a document while selecting and replacing their own font files", () => {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-page-font-"));
	try {
		const a = { dir: join(dir, "a") },
			b = { dir: join(dir, "b") };
		const doc = fourSplitDocument();
		const first = pageText(a, doc);
		const file = join(a.dir, "fonts", "Pretendard-SemiBold.otf");
		mkdirSync(join(a.dir, "fonts"), { recursive: true });
		copyFileSync(join(LIBRARY_FONTS, "Pretendard-Regular.otf"), file);
		const next = pageText(a, doc);
		expect(next.fonts[0]?.file).toBe(file);
		expect(next).toEqual(exhaustive(a, doc));
		expect(pageText(b, doc)).toEqual(first);
		copyFileSync(join(LIBRARY_FONTS, "Pretendard-ExtraBold.otf"), file);
		const replaced = pageText(a, doc);
		expect(replaced).not.toBe(next);
		expect(replaced).toEqual(exhaustive(a, doc));
		unlinkSync(file);
		expect(pageText(a, doc)).toEqual(first);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an unavailable family can be installed and measured on the same document", () => {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-new-font-"));
	try {
		const project = { dir },
			base = fourSplitDocument();
		const doc = {
			...base,
			assets: base.assets.map((a) =>
				a.kind === "text"
					? { ...a, props: { ...a.props, font_family: "LocalFixture" } }
					: a,
			),
		};
		expect(() => pageText(project, doc)).toThrow("no font file");
		mkdirSync(join(dir, "fonts"));
		copyFileSync(
			join(LIBRARY_FONTS, "Pretendard-Regular.otf"),
			join(dir, "fonts", "LocalFixture-Regular.otf"),
		);
		expect(pageText(project, doc)).toEqual(exhaustive(project, doc));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
