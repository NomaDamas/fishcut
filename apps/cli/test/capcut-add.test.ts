// The core commands of a new CapCut 조각 (src/capcut-edit/add.ts) on a synthetic draft (all values plainly fake): the
// ids are repeatable, so adding the same file at the same place twice is a duplicate, but adding it again after the
// first one was deleted is not.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { type AddSpec, addCommands } from "../src/capcut-edit/add.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-add-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const sound = join(temp, "fake-sound.wav");
writeFileSync(sound, "fake bytes of a sound");

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const apply = (doc: VideoDocument, plan: ReturnType<typeof addCommands>) => {
	const r = runner.apply(doc, plan.commands, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
};
const spec: AddSpec = {
	seed: {
		entry: "audio",
		type: "music",
		path: sound,
		name: "fake-sound.wav",
		duration_us: 2_000_000,
	},
	name: "music add",
	idSeed: `music add|${sound}|6000000`,
	atUs: 6_000_000,
	file: sound,
};

// b7c9b0711: generated additions and deletions revisit the same placement while its file stays pooled.
test("live placements determine whether re-adding a pooled file is a duplicate", () => {
	const draft = readDraftFolder(join(temp, "synthetic-basic"));
	const initial = JSON.parse(
		JSON.stringify(draftToDocument(draft, { media: () => undefined }).doc),
	) as VideoDocument;
	for (let mask = 0; mask < 16; mask++) {
		let state = initial;
		const live = new Map<number, string>();
		const ids = new Map<number, string>();
		for (const [step, slot] of [0, 1, 0, 1, 0, 1].entries()) {
			const placement = {
				...spec,
				atUs: spec.atUs + slot * 3_000_000,
				idSeed: `${spec.idSeed}-${slot}`,
			};
			const previous = live.get(slot);
			if (previous !== undefined) {
				expect(() => addCommands(state, placement)).toThrow(
					"already in the draft",
				);
				if ((mask & (1 << (step - 2))) !== 0) {
					const deleted = runner.apply(state, {
						type: "segment.delete",
						params: { segment_id: previous },
					});
					if (!deleted.ok) throw new Error(JSON.stringify(deleted.errors));
					state = deleted.doc;
					live.delete(slot);
				}
			} else {
				const plan = addCommands(state, placement);
				const known = ids.get(slot);
				if (known !== undefined) expect(plan.segmentId).toBe(known);
				ids.set(slot, plan.segmentId);
				state = apply(state, plan);
				live.set(slot, plan.segmentId);
			}
			const active = state.tracks.flatMap((t) => t.segments.map((s) => s.id));
			for (const [key, id] of ids)
				expect(active.includes(id)).toBe(live.has(key));
		}
	}
});
