// The license texts the notices quote (packages/core/ffmpeg/licenses, THIRD_PARTY_NOTICES.md) are the ones in the
// pinned sources: every file pin.json names is here, and when this checkout's build is there its copies are the same.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PROGRAM_ROOT } from "../program-root.ts";
import { FFMPEG_HOME, FFMPEG_PIN_FILE, ffmpegMissing } from "./index.ts";

interface Source {
	name: string;
	license_files: string[];
}
const pin = JSON.parse(
	readFileSync(join(PROGRAM_ROOT, FFMPEG_PIN_FILE), "utf8"),
) as { ffmpeg: Source; libraries: Source[] };
const texts = [pin.ffmpeg, ...pin.libraries].flatMap((s) =>
	s.license_files.map((f) => join(s.name, basename(f))),
);
const HERE = join(import.meta.dir, "licenses");

describe("the license texts of the pinned ffmpeg", () => {
	test("every license file pin.json names is in packages/core/ffmpeg/licenses", () => {
		expect(texts.filter((t) => !existsSync(join(HERE, t)))).toEqual([]);
	});

	test.skipIf(Boolean(ffmpegMissing()))(
		"they are the build's own copies, taken from the pinned sources",
		() => {
			const differ = texts.filter(
				(t) =>
					!readFileSync(join(HERE, t)).equals(
						readFileSync(join(FFMPEG_HOME, "licenses", t)),
					),
			);
			expect(differ).toEqual([]);
		},
	);
});
