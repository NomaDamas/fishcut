// placeClip: a rendered clip moves from the job's work folder into the project only when the destination folder's
// real path is inside the real project folder (a link swapped in during the render is refused).
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HyperFramesProvider } from "@fishcut/core/providers";
import {
	BUILD_MARKER,
	compositionWorkerJob,
	placeBuild,
	placeClip,
} from "../src/composition-work.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-place."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function staged(): string {
	const file = join(temp(), "clip.mp4");
	writeFileSync(file, "clip bytes");
	return file;
}

// 1c09619a3 (#947): a provider's diagnostic notices reach the job in their original order, even if it later stops.
test("the composition worker forwards emitted provider notices exactly once as they arrive", async () => {
	for (let count = 0; count <= 3; count++) {
		const dir = temp();
		const emitted = Array.from({ length: count }, (_, i) => `diagnostic ${i}`);
		const seen: string[] = [];
		const provider = spyOn(
			HyperFramesProvider.prototype,
			"renderComposition",
		).mockImplementation(async (_req, ctx) => {
			for (const message of emitted) ctx.notice?.(message);
			throw new Error("fixture stopped");
		});
		try {
			await expect(
				compositionWorkerJob.run(
					{
						provider: "hyperframes",
						model: "hyperframes",
						dir,
						project_dir: dir,
						entry: "index.html",
						out: join(dir, "out.mp4"),
					},
					{
						dataDir: dir,
						jobId: "test",
						signal: new AbortController().signal,
						progress: () => {},
						notice: (m) => seen.push(m),
					},
				),
			).rejects.toThrow("fixture stopped");
			expect(seen).toEqual(emitted);
		} finally {
			provider.mockRestore();
		}
	}
});

describe("placeClip", () => {
	test("moves the clip into a folder inside the project (control)", () => {
		const project = temp();
		const src = staged();
		const out = join(project, "media", "composition", "run_1", "clip.mp4");
		placeClip(src, out, project);
		expect(readFileSync(out, "utf8")).toBe("clip bytes");
		expect(existsSync(src)).toBe(false);
	});

	test("refuses a destination that a link sends outside the project", () => {
		const project = temp();
		const outside = temp();
		symlinkSync(outside, join(project, "media"));
		const src = staged();
		const out = join(project, "media", "composition", "run_1", "clip.mp4");
		expect(() => placeClip(src, out, project)).toThrow(
			"outside the project folder",
		);
		expect(existsSync(src)).toBe(true);
		expect(readdirSync(join(outside, "composition", "run_1"))).toEqual([]);
	});
});

describe("placeBuild (composition.build)", () => {
	test("replaces an earlier build of its own and refuses a folder a person made", () => {
		const project = temp();
		const first = join(temp(), "composition");
		mkdirSync(first);
		writeFileSync(join(first, "index.html"), "one");
		writeFileSync(join(first, BUILD_MARKER), "{}");
		const out = join(project, "hf");
		placeBuild(first, out, project);
		expect(readFileSync(join(out, "index.html"), "utf8")).toBe("one");
		const second = join(temp(), "composition");
		mkdirSync(second);
		writeFileSync(join(second, "index.html"), "two");
		writeFileSync(join(second, BUILD_MARKER), "{}");
		placeBuild(second, out, project);
		expect(readFileSync(join(out, "index.html"), "utf8")).toBe("two");
		// a folder without the marker is a person's: untouched
		unlinkSync(join(out, BUILD_MARKER));
		const third = join(temp(), "composition");
		mkdirSync(third);
		expect(() => placeBuild(third, out, project)).toThrow(
			"was not built by composition.build",
		);
		expect(readFileSync(join(out, "index.html"), "utf8")).toBe("two");
	});

	test("refuses a destination that a link sends outside the project", () => {
		const project = temp();
		const outside = temp();
		symlinkSync(outside, join(project, "build"));
		const staged = join(temp(), "composition");
		mkdirSync(staged);
		expect(() =>
			placeBuild(staged, join(project, "build", "hf"), project),
		).toThrow("outside the project folder");
		expect(existsSync(join(outside, "hf"))).toBe(false);
	});
});
