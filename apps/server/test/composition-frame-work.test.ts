import { expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compositionStartWorkerJob } from "../src/composition-frame-work.ts";

test("composition.start publishes a verified starter and leaves the destination empty on a digest mismatch", async () => {
	const project = mkdtempSync(join(tmpdir(), "fc-gsap-start."));
	const dest = join(project, "hf");
	const ctx = {
		dataDir: project,
		jobId: "test",
		signal: new AbortController().signal,
		progress() {},
		notice() {},
	};
	const start = (gsap: string) =>
		compositionStartWorkerJob.run(
			{
				frame: "canvas",
				id: "demo",
				title: "Demo",
				project_dir: project,
				dest,
				fonts_dir: resolve(
					import.meta.dir,
					"../../../packages/core/library/fonts",
				),
				gsap,
			},
			ctx,
		);
	try {
		const wrong = join(project, "wrong.js");
		writeFileSync(wrong, "different version");
		await expect(start(wrong)).rejects.toThrow("expected GSAP");
		expect(existsSync(dest)).toBe(false);
		const pinned = require.resolve("gsap/dist/gsap.min.js");
		await start(pinned);
		expect(readFileSync(join(dest, "assets/vendor/gsap.min.js"))).toEqual(
			readFileSync(pinned),
		);
	} finally {
		rmSync(project, { recursive: true, force: true });
	}
});
