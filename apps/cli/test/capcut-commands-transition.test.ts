import "./capcut-edit-env.ts";
import { afterAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	CAPCUT_DRAFT_LISTS_KEY,
	CAPCUT_EXTRA_REFS_KEY,
} from "@fishcut/core/capcut/draft-entries";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(import.meta.dirname, ".capcut-transition."));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const SEGMENT = "5EED0010-0000-4000-8000-000000000001";
const transition = {
	id: "5EED00A0-0000-4000-8000-000000000001",
	type: "transition",
	name: "synthetic dissolve",
	resource_id: "synthetic-transition",
	effect_id: "synthetic-transition",
	third_resource_id: "synthetic-transition",
	path: "/synthetic-capcut/User Data/Cache/effect/synthetic-transition/fade",
	duration: 500_000,
	is_overlap: true,
	category_id: "synthetic",
	category_name: "Synthetic",
	is_ai_transition: false,
};

function makeDraft(name: string, withTransition = false): string {
	const root = join(temp, name);
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const file of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, file), `fake bytes of ${file}`);
	for (const [rel, body] of Object.entries(syntheticDrafts())) {
		const path = join(root, rel);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, body.replaceAll("/synthetic-media", media), "utf8");
	}
	const draft = join(root, "synthetic-basic");
	if (withTransition) {
		const folder = readDraftFolder(draft);
		for (const rel of ["draft_info.json", folder.timelinePath]) {
			const path = join(draft, rel);
			const info = JSON.parse(readFileSync(path, "utf8")) as {
				[key: string]: unknown;
				tracks: { segments: Record<string, unknown>[] }[];
			};
			const draftLists = info[CAPCUT_DRAFT_LISTS_KEY] as {
				transitions?: unknown[];
			};
			draftLists.transitions = [transition];
			const segment = info.tracks[0]?.segments[0];
			if (segment) refsOf(segment).push(transition.id);
			writeFileSync(path, JSON.stringify(info));
		}
	}
	return draft;
}

function active(draft: string): string {
	return join(draft, readDraftFolder(draft).timelinePath);
}

function refsOf(segment: Record<string, unknown>): string[] {
	const refs = segment[CAPCUT_EXTRA_REFS_KEY];
	return Array.isArray(refs) ? (refs as string[]) : [];
}

async function cli(...args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args, "--json"], {
		out: (line) => out.push(line),
		err: (line) => err.push(line),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, result: JSON.parse(out.join("\n")), stderr: err.join("\n") };
}

function transitionOf(draft: string) {
	const info = JSON.parse(readFileSync(active(draft), "utf8")) as {
		[key: string]: unknown;
		tracks: { segments: Record<string, unknown>[] }[];
	};
	const refs = refsOf(info.tracks[0]?.segments[0] ?? {});
	const draftLists = info[CAPCUT_DRAFT_LISTS_KEY] as {
		transitions?: Record<string, unknown>[];
	};
	return (draftLists.transitions ?? []).find((entry) =>
		refs.includes(String(entry.id)),
	);
}

// fdbf3faa4, 34235ebb0: the raw transition entry and its segment reference agree after
// edits with different overlap settings and durations. The donor always retains its own fields.
test("generated transition settings survive a write and retain their donor identity", async () => {
	const donor = makeDraft("generated-donor", true),
		target = makeDraft("generated-target");
	for (const ms of [100, 320, 650])
		for (const overlap of [false, true]) {
			const out = join(temp, `generated-${ms}-${overlap}`);
			const result = await cli(
				"transition",
				"set",
				target,
				"--segment",
				SEGMENT,
				"--donor",
				donor,
				"--duration",
				`${ms}ms`,
				"--overlap",
				overlap ? "on" : "off",
				"--out",
				out,
			);
			expect(result.code).toBe(0);
			const saved = transitionOf(out);
			expect(saved).toMatchObject({
				resource_id: transition.resource_id,
				duration: ms * 1000,
				is_overlap: overlap,
			});
			expect(saved?.id).not.toBe(transition.id);
		}
	expect(transitionOf(donor)).toMatchObject(transition);
});
test("copies, updates and removes a saved transition through the CapCut draft [feature: transition]", async () => {
	const donor = makeDraft("donor", true);
	const target = makeDraft("target");
	const copied = join(temp, "copied");
	const preview = await cli(
		"transition",
		"set",
		target,
		"--segment",
		SEGMENT,
		"--donor",
		donor,
		"--out",
		copied,
		"--dry-run",
	);
	expect(preview.result).toMatchObject({
		ok: true,
		changed: true,
		dry_run: true,
	});
	const written = await cli(
		"transition",
		"set",
		target,
		"--segment",
		SEGMENT,
		"--donor",
		donor,
		"--out",
		copied,
	);
	expect(written.result).toMatchObject({
		ok: true,
		changed: true,
		verified: true,
	});
	expect(written.result.warnings.join(" ")).toContain("does not render");
	expect(transitionOf(copied)).toMatchObject({
		type: "transition",
		name: "synthetic dissolve",
		resource_id: "synthetic-transition",
		duration: 500_000,
		is_overlap: true,
	});
	expect(transitionOf(copied)?.id).not.toBe(transition.id);

	const updated = join(temp, "updated");
	await cli(
		"transition",
		"set",
		copied,
		"--segment",
		SEGMENT,
		"--duration",
		"750ms",
		"--overlap",
		"off",
		"--name",
		"synthetic cut",
		"--out",
		updated,
	);
	expect(transitionOf(updated)).toMatchObject({
		name: "synthetic cut",
		duration: 750_000,
		is_overlap: false,
	});

	const removed = join(temp, "removed");
	await cli(
		"transition",
		"set",
		updated,
		"--segment",
		SEGMENT,
		"--off",
		"--out",
		removed,
	);
	expect(transitionOf(removed)).toBeUndefined();
	const sourceRefs = JSON.parse(readFileSync(active(target), "utf8")) as {
		tracks: { segments: Record<string, unknown>[] }[];
	};
	expect(refsOf(sourceRefs.tracks[0]?.segments[0] ?? {})).not.toContain(
		transition.id,
	);
});

test("transition set refuses a target without saved CapCut transition fields", async () => {
	const target = makeDraft("missing");
	const result = await cli(
		"transition",
		"set",
		target,
		"--segment",
		SEGMENT,
		"--out",
		join(temp, "missing-out"),
	);
	expect(result.code).toBe(1);
	expect(result.result.error.code).toBe("needs_mapping");
	expect(result.result.error.message).toContain(
		"add the transition in CapCut first",
	);
});
