// The generation inputs of AC-5: the files that decide what the `fishcut-test-augment` draft holds. The "CapCut opened
// it" evidence records their hash, and AC-5 fails once any of them differs, because CapCut then has not opened the draft
// this code makes. Content is read from the working tree, so an uncommitted change counts too.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export interface GenerationInput {
	/** Repository-relative file or folder. */
	readonly path: string;
	readonly why: string;
	/** In a folder: subfolders that are not inputs (listed on their own, or not used). */
	readonly skip?: readonly string[];
}

/**
 * Left off on purpose: the shared editor model (`packages/core/{document,commands,kinds,history,planner,templates}`):
 * every edit uses it, its own tests and AC-1 to AC-4 check it, and listing it would make every editor change wait for
 * CapCut; AC-5's draft and frames steps still check where `segment.insert` and `canvas.set` put the clips. Also left
 * off: the CLI wiring of other edit commands (`capcut-edit/{index,asset,commands,reverse,text-commands}.ts`), the
 * resource checks that refuse but do not write (`capcut-resources.ts`), Fishcut's renderer
 * (`apps/server` apart from `project.ts` and `routes.ts`), the other test drafts in `packages/core/capcut/fixtures`. In a listed folder,
 * tests (`*.test.ts`) and docs (`*.md`) are not inputs.
 */
export const GENERATION_INPUTS: readonly GenerationInput[] = [
	{
		path: "apps/cli/src/capcut-proof/ac-5.ts",
		why: "the recipe: base clip, canvas, times and ranges of the 3 조각",
	},
	{
		path: "apps/cli/src/capcut-proof/ac-5-inputs.ts",
		why: "this list: a changed list is a changed rule",
	},
	{
		path: "apps/cli/src/capcut-edit/insert.ts",
		why: "capcut insert: renders the compositions, encodes ProRes 4444, names and copies the clip files",
	},
	{
		path: "apps/cli/src/capcut-edit/add.ts",
		why: "the segment.insert command, the ids of the new entries and their seeds (seedFromAsset with the CLI's options)",
	},
	{
		path: "apps/cli/src/capcut-edit/units.ts",
		why: "reads the times and ranges (3500ms, 500ms-2s)",
	},
	{
		path: "apps/cli/src/capcut-edit/engine.ts",
		why: "applyEdit: the edit pipeline, the new-entry batch, the write judgement, the write plan and the read-back",
	},
	{
		path: "apps/cli/src/capcut-edit/history.ts",
		why: "asks the daemon to start the draft project: the draft, the draft it reads and the CLI's cache roots",
	},
	{
		path: "apps/server/src/project.ts",
		why: "the daemon starts the draft project from the draft (openDraftProject), runs the new-entry batch on each forward request and writes the draft of each committed change",
	},
	{
		path: "apps/server/src/routes.ts",
		why: "POST /api/capcut/draft-project: the draft, the source and the cache roots the start imports with",
	},
	{
		path: "packages/core/capcut",
		why: "the CapCut codec: draft -> document, document -> draft, new entries and their batch, the write judgement, ids, the folder write",
		skip: ["fixtures"],
	},
	{
		path: "packages/core/capcut/fixtures/synthetic-empty",
		why: "the empty draft the recipe starts from",
	},
	{
		path: "scripts/capcut-proof/augment",
		why: "the HyperFrames and three.js compositions",
	},
	{
		path: "packages/core/templates/compositions/product-stage/assets/vendor/three.min.js",
		why: "the three.js bundle copied into three-cube",
	},
	{
		path: "packages/core/providers/visual/hyperframes/runtime.json",
		why: "the pinned HyperFrames that renders both clips",
	},
	{
		path: "packages/core/ffmpeg/pin.json",
		why: "the pinned ffmpeg that encodes the base clip and the ProRes clips",
	},
];

export interface GenerationInputs {
	/** sha256 over `entries`. */
	readonly sha256: string;
	/** Listed path -> sha256 of its content (a folder: of its files' paths and contents), or "missing". */
	readonly entries: Readonly<Record<string, string>>;
}

const sha = (data: string | Buffer) =>
	createHash("sha256").update(data).digest("hex");

function filesUnder(dir: string, skip: ReadonlySet<string>): string[] {
	const out: string[] = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) {
			if (!skip.has(p)) out.push(...filesUnder(p, skip));
		} else if (
			// Finder writes .DS_Store by itself; tests and docs do not make the draft
			e.name !== ".DS_Store" &&
			!e.name.endsWith(".test.ts") &&
			!e.name.endsWith(".md")
		)
			out.push(p);
	}
	return out;
}

function contentHash(file: string, skip: readonly string[] = []): string {
	if (!existsSync(file)) return "missing";
	if (!statSync(file).isDirectory()) return sha(readFileSync(file));
	const lines = filesUnder(file, new Set(skip.map((s) => join(file, s))))
		.map((f) => `${relative(file, f)}\0${sha(readFileSync(f))}`)
		.sort();
	return sha(lines.join("\n"));
}

export function generationInputs(
	root: string,
	list: readonly GenerationInput[] = GENERATION_INPUTS,
): GenerationInputs {
	const entries: Record<string, string> = {};
	for (const { path, skip } of list)
		entries[path] = contentHash(join(root, path), skip);
	const lines = Object.keys(entries)
		.sort()
		.map((p) => `${p}\0${entries[p]}`);
	return { sha256: sha(lines.join("\n")), entries };
}

/** Listed paths whose hash differs between two records (a path only one of them has counts too). */
export function changedInputs(
	recorded: Readonly<Record<string, string>> | undefined,
	now: Readonly<Record<string, string>>,
): string[] {
	const keys = new Set([...Object.keys(recorded ?? {}), ...Object.keys(now)]);
	return [...keys].filter((k) => recorded?.[k] !== now[k]).sort();
}
