import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanFacts, factsFromInfo } from "@fishcut/core/providers";
import { siblingInfoFacts } from "../src/reference.ts";

// 425291ba9 (#1441): adding the local copy of a download lost the credited track and artist that a downloaded reference supplied to song identification.
test("adding a local reference keeps the same source facts as its download across optional metadata", () => {
	const root = mkdtempSync(join(tmpdir(), "fishcut-reference-sidecar-"));
	try {
		const file = join(root, "saved.reel.mp4");
		const sidecar = join(root, "saved.reel.info.json");
		const source = "https://example.test/fixture";
		for (const track of [
			undefined,
			"Original Sound - Creator",
			"Recorded Song",
		]) {
			for (const views of [undefined, 0, 12345]) {
				for (const uploader of [undefined, "Fixture Channel"]) {
					const info = {
						webpage_url: source,
						title: "Fixture Title",
						upload_date: "20280229",
						track,
						artist: "Fixture Artist",
						view_count: views,
						uploader,
						duration: 3.5,
						description: "Fixture line\n\n#fixture",
					};
					writeFileSync(sidecar, JSON.stringify(info));
					const { duration_s, ...downloaded } = cleanFacts(
						factsFromInfo(info, source),
						source,
					);
					const expected = {
						source_url: source,
						title: "Fixture Title",
						description: "Fixture line\n\n#fixture",
						upload_date: "2028-02-29",
						...(track === "Recorded Song"
							? { music_track: track, music_artist: "Fixture Artist" }
							: {}),
						...(views === undefined ? {} : { view_count: views }),
						...(uploader === undefined ? {} : { uploader }),
					};
					expect(downloaded).toEqual(expected);
					expect(duration_s).toBe(3.5);
					expect(siblingInfoFacts(file)).toEqual(expected);
				}
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
