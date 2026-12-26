// An edit that leaves the document as it is (#1554 point 4), the CLI's side, pinned as it is: `./fishcut capcut`
// answers `changed: false` with nothing written and nothing recorded, not `needs_mapping` (that answer is for an edit
// that changes the document and no file of the draft). The screen's side is in
// apps/server/test/capcut-draft-pool-unchanged.test.ts. All values plainly fake.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

/** lsof on a busy machine. */
const SLOW = 60_000;

const temp = realpathSync(mkdtempSync(join(tmpdir(), "capcut-unchanged-")));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const mediaDir = join(temp, "media-src");
mkdirSync(mediaDir);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(mediaDir, f), `fake bytes of ${f}`);
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", mediaDir), "utf8");
}

async function cli(args: string[]) {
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

/** Every file of the draft folder with its bytes. */
function snapshot(draft: string): string {
	const files: string[] = [];
	const walk = (dir: string, rel: string) => {
		for (const name of readdirSync(dir).sort()) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p, `${rel}${name}/`);
			else files.push(`${rel}${name} ${readFileSync(p).toString("base64")}`);
		}
	};
	walk(draft, "");
	return files.join("\n");
}

describe("an edit that leaves the document as it is, from the CLI (#1554 point 4)", () => {
	test(
		"the value a 조각 has: changed false, no file written, no history entry",
		async () => {
			const draft = join(temp, "fishcut-test-unchanged");
			cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
			const info = JSON.parse(
				readFileSync(join(draft, "draft_info.json"), "utf8"),
			) as {
				tracks: { type: string; segments: { id: string; volume: number }[] }[];
			};
			const audio = info.tracks.find((t) => t.type === "audio")?.segments[0];
			if (!audio) throw new Error("the synthetic draft has an audio 조각");
			const volume = (value: number) =>
				cli([
					"audio",
					"volume",
					draft,
					"--segment",
					audio.id,
					"--volume",
					String(value),
					"--json",
				]);

			const before = snapshot(draft);
			const same = await volume(audio.volume);
			expect(same.code).toBe(0);
			expect(JSON.parse(same.out)).toMatchObject({
				ok: true,
				changed: false,
				mode: "none",
				files: [],
			});
			expect(snapshot(draft)).toBe(before);

			// a real change, then the same value again: one history entry, not two
			expect(JSON.parse((await volume(0.25)).out).changed).toBe(true);
			const written = snapshot(draft);
			const again = JSON.parse((await volume(0.25)).out);
			expect(again).toMatchObject({ changed: false, files: [] });
			expect(snapshot(draft)).toBe(written);
			const undo = async () =>
				JSON.parse((await cli(["undo", draft, "--json"])).out) as {
					changed: boolean;
				};
			expect((await undo()).changed).toBe(true);
			expect((await undo()).changed).toBe(false);
		},
		SLOW,
	);
});
