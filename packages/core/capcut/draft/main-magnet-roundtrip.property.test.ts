import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../../commands/index.ts";
import { kinds } from "../../test/fixtures/sample-document.ts";
import { documentToDraft, draftToDocument } from "../document.ts";
import { writeSyntheticDrafts } from "../synthetic-drafts.ts";
import { readDraftFolder, writeDraftFolder } from "./draft-folder.ts";

// 405d25365 (#1303): changing Fishcut's main-track magnet must also change CapCut's native switch when unrelated track settings are written in the same batch.
test("draft export keeps the native main-track magnet, independent track edits and unrelated configuration through reimport", () => {
	const root = mkdtempSync(join(tmpdir(), "fishcut-magnet-roundtrip-"));
	try {
		const src = join(root, "src");
		writeSyntheticDrafts(src);
		const input = join(src, "synthetic-basic");
		const active = readDraftFolder(input).timelinePath;
		const files = [...new Set(["draft_info.json", active])];
		const originals = files.map((rel) =>
			JSON.parse(readFileSync(join(input, rel), "utf8")),
		);
		const runner = new CommandRunner(kinds, createDefaultCommands());
		const media = (r: { path: string }) => ({
			rel: `media/${r.path.split("/").at(-1)}`,
			sha256: "a".repeat(64),
		});
		for (const prior of [false, true]) {
			const config = {
				...originals[0].config,
				maintrack_adsorb: prior,
				subtitle_sync: !prior,
				video_mute: prior,
				fixture_extra: { seed: prior ? 3 : 7 },
			};
			for (const [i, rel] of files.entries())
				writeFileSync(
					join(input, rel),
					JSON.stringify({ ...originals[i], config }),
				);
			const donor = readDraftFolder(input);
			const doc = draftToDocument(donor, { media }).doc;
			const main = doc.tracks.find((t) => t.main),
				audio = doc.tracks.find((t) => t.type === "audio");
			if (!main || !audio)
				throw Error("the fixture needs a main and an audio track");
			expect(main.main?.magnet).toBe(prior);
			for (const mask of [0, 1, 2, 3, 4, 5, 6, 7]) {
				const magnet = !!(mask & 1),
					muted = !!(mask & 2),
					locked = !!(mask & 4);
				const applied = runner.apply(
					doc,
					[
						{ type: "track.set_main", params: { track_id: main.id, magnet } },
						{
							type: "track.set",
							params: { track_id: audio.id, muted, locked },
						},
					],
					{ actor: "human" },
				);
				if (!applied.ok) throw Error(JSON.stringify(applied.errors));
				const out = join(root, `out-${prior}-${mask}`);
				writeDraftFolder(documentToDraft(applied.doc, donor), out);
				const written = readDraftFolder(out);
				const native = JSON.parse(
					readFileSync(join(out, written.timelinePath), "utf8"),
				);
				expect(native.config).toEqual({ ...config, maintrack_adsorb: magnet });
				const back = draftToDocument(written, { media }).doc;
				expect(back.tracks.find((t) => t.id === main.id)?.main).toEqual({
					magnet,
				});
				const other = back.tracks.find((t) => t.id === audio.id);
				expect([!!other?.muted, !!other?.locked]).toEqual([muted, locked]);
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
