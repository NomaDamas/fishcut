// `./fishcut capcut` on a draft whose neighbouring 조각 overlap on one track (#1718): the refusal names the track, both
// 조각 and the times, for `show` and for an edit, and the draft stays byte for byte. All values plainly fake.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-overlap-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
}

const TEXT_TRACK = "5EED0050-0000-4000-8000-000000000002";
const CAPTION = "5EED0010-0000-4000-8000-000000000003";
const NEXT = "5EED0010-0000-4000-8000-0000000000F1";
const TIMELINES = [
	"draft_info.json",
	"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
];

/** The synthetic draft with a second text 조각 that starts 1 µs before the caption (500000..2500000) ends. */
const overlapping = join(temp, "drafts", "fishcut-test-overlap");
cpSync(join(temp, "src", "synthetic-basic"), overlapping, { recursive: true });
for (const f of TIMELINES) {
	const file = join(overlapping, f);
	const info = JSON.parse(readFileSync(file, "utf8")) as {
		tracks: { id: string; segments: { [k: string]: unknown }[] }[];
	};
	const track = info.tracks.find((t) => t.id === TEXT_TRACK);
	const caption = track?.segments[0];
	track?.segments.push({
		...caption,
		id: NEXT,
		target_timerange: { start: 2_499_999, duration: 1_000_000 },
	});
	writeFileSync(file, JSON.stringify(info));
}

async function capcut(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

const bytes = (dir: string) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.sort()
		.map((f) => {
			try {
				return [f, readFileSync(join(dir, f), "utf8")];
			} catch {
				return [f, null];
			}
		});

describe("a draft with overlapping 조각 is refused with the pair named", () => {
	const named = (text: string) => {
		expect(text).toContain("tracks[1]");
		expect(text).toContain(TEXT_TRACK);
		expect(text).toContain(`segment "${NEXT}" starts at 2499999 µs`);
		expect(text).toContain(`before "${CAPTION}" ends at 2500000 µs`);
		expect(text).not.toContain("could not make the draft");
	};

	test("capcut show", async () => {
		const before = bytes(overlapping);
		const r = await capcut(["show", overlapping]);
		expect(r.code).toBe(1);
		named(r.err);
		expect(bytes(overlapping)).toEqual(before);
	});

	test("an edit (dry run)", async () => {
		const before = bytes(overlapping);
		const r = await capcut([
			"segment",
			"delete",
			overlapping,
			"--segment",
			CAPTION,
			"--dry-run",
		]);
		expect(r.code).toBe(1);
		named(r.err);
		expect(bytes(overlapping)).toEqual(before);
	});
});
