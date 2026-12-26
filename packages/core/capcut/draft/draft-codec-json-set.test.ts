// The guard of `isCodecJsonPath` (#1717): a read opens as trees only the JSON files that list names, and every other file is
// carried raw and copied as it is. So a JSON file the codec writes that the list lacks would be copied with its old
// content, and a change to it would vanish without a word. This fails when the codec makes a JSON file the list does not
// name: by what a write of the synthetic drafts emits, and by the places in the code that make one.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../../commands/index.ts";
import type { VideoDocument } from "../../document/index.ts";
import { kinds } from "../../test/fixtures/sample-document.ts";
import { documentToDraft, draftToDocument } from "../document.ts";
import { NAMESPACE_FILE } from "../namespace.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import { isCodecJsonPath, readDraftFolder } from "./draft-folder.ts";
import { mediaByStat, thisMacCache } from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-json-set-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text.replaceAll(SYNTHETIC_MEDIA, media), "utf8");
}
const runner = new CommandRunner(kinds, createDefaultCommands());

describe("every JSON file the codec makes is one a read opens", () => {
	for (const name of [
		"synthetic-basic",
		"synthetic-compound",
		"synthetic-empty",
	])
		test(`a write of ${name} emits JSON trees only at paths isCodecJsonPath names`, () => {
			const donor = readDraftFolder(join(temp, "src", name));
			const doc = JSON.parse(
				JSON.stringify(
					draftToDocument(donor, {
						media: mediaByStat,
						cache: thisMacCache([]),
					}).doc,
				),
			) as VideoDocument;
			// the unchanged document, then one with a Fishcut-only value (a muted track makes `fishcut.json`), a new name and
			// a changed 조각 (the timeline, its root copy and `draft_meta_info.json` change)
			const steps: VideoDocument[] = [doc];
			const audio = doc.tracks.find((t) => t.type === "audio");
			if (audio) {
				const muted = runner.apply(
					doc,
					[
						{
							type: "track.set",
							params: { track_id: audio.id, muted: true },
						} satisfies Command,
					],
					{ actor: "human" },
				);
				if (!muted.ok) throw new Error(JSON.stringify(muted.errors));
				steps.push(muted.doc);
			}
			steps.push({ ...doc, name: `${doc.name} renamed` });
			const emitted = new Set<string>();
			for (const step of steps) {
				const out = documentToDraft(JSON.parse(JSON.stringify(step)), donor);
				for (const f of out.files) if (f.kind === "json") emitted.add(f.path);
			}
			for (const path of emitted)
				expect(isCodecJsonPath(path), `${path} is written as JSON`).toBe(true);
			// the files a write of this draft emits are not none: the check above looks at something
			expect(emitted.has(donor.timelinePath)).toBe(true);
			expect(emitted.has("draft_info.json")).toBe(true);
			if (audio) expect(emitted.has(NAMESPACE_FILE)).toBe(true);
		});

	test("the places in the code that make a JSON file name only paths isCodecJsonPath names", () => {
		const coreDir = join(import.meta.dir, "../..");
		const files = ["capcut/from-document.ts", "capcut/draft/draft-folder.ts"];
		// no other source file of the codec makes a JSON file entry
		const here = new Bun.Glob("**/*.ts").scanSync({ cwd: coreDir });
		const makers = [...here].filter(
			(f) =>
				!f.endsWith(".test.ts") &&
				readFileSync(join(coreDir, f), "utf8").includes('kind: "json"'),
		);
		expect(makers.sort()).toEqual([...files].sort());
		// each entry it makes there is named by a path the list covers
		const allowed = new Set([
			"source.timelinePath",
			"draft.timelinePath",
			"NAMESPACE_FILE",
			"path",
		]);
		for (const file of files) {
			const text = readFileSync(join(coreDir, file), "utf8");
			const entries = [
				...text.matchAll(/kind: "json",\s*path: ([^,\n]+?),/g),
			].map((m) => (m[1] as string).trim());
			expect(entries.length, `${file} makes JSON file entries`).toBeGreaterThan(
				0,
			);
			for (const path of entries) {
				const literal = /^"([^"]+)"$/.exec(path)?.[1];
				if (literal !== undefined)
					expect(isCodecJsonPath(literal), `${file} makes ${literal}`).toBe(
						true,
					);
				else
					expect(
						allowed.has(path),
						`${file} makes a JSON file entry at ${path}, which this test does not know: add its path to isCodecJsonPath and here`,
					).toBe(true);
			}
		}
	});
});
