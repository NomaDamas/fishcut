import { expect, test } from "bun:test";
import { join } from "node:path";

test("preview reuses one source across 500 cuts and only retains simultaneous extra streams", () => {
	// Module replacement is confined to a subprocess, never another test's source module.
	const result = Bun.spawnSync(
		[process.execPath, join(import.meta.dir, "preview-stream-pool-fixture.ts")],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
	const rows = new TextDecoder()
		.decode(result.stdout)
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	expect(rows[0]).toMatchObject({
		segments: 500,
		opened: 1,
		retained: 1,
		peak: 1,
	});
	expect(rows[1]).toMatchObject({ phase: "two-overlays", live: 2 });
	expect(rows[2]).toMatchObject({ phase: "sequential-again", live: 1 });
	expect(rows[3]).toMatchObject({ live: 0 });
	expect(rows[5]).toMatchObject({
		phase: "failed-draw-lease",
		sameDocumentSeek: "rendered",
		latePicture: "discarded",
		oldQueued: "discarded",
		unhandled: 0,
	});
	expect(rows[4]).toMatchObject({
		phase: "never-resolving-obsolete-open",
		direct: "rendered",
		pump: "rendered",
		disposed: "settled",
	});
});
