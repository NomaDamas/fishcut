// Example posters of the script styles (#774): one small real render per style, drawn through the normal current
// pipeline from the style's committed AC-9 fixture (scripts/proof/fixtures/templates/<style>--<frame>/), shown on
// the start screen's template cards.
//   bun scripts/proof/lib/style-posters.ts --check
//       every style of packages/core/templates/styles has a poster and its stamp matches the inputs (no render).
//       Exit 0 when it does, 1 with one line per problem. Runs in `bash scripts/check.sh`.
//   bun scripts/proof/lib/style-posters.ts --render [--only a,b] [--work <dir>]
//       builds each style's fixture pair with the current CLI (the same `buildPair` AC-9 uses), renders ONE frame at
//       POSTER_AT of the document with the export's renderer, scales it to POSTER_WIDTH, and writes
//       packages/core/templates/posters/<style>.jpg and stamps.json. Needs a daemon (the Proof runner's, or this
//       command starts one) and the machine the AC-9 pairs build on (HyperFrames, Manim, Blender where the pair
//       uses them); it runs heavy, so run it under the heavy lock.
// The stamp (`inputs_sha256`) covers what decides the picture: the style file (without the fields of
// NON_PICTURE_STYLE_FIELDS, today the card's own text `card_summary`), its frame file, the fixture pair's manifest entry
// and the rule below. It does not cover renderer code: change the renderer and the posters stay valid until someone
// re-renders (--render --only <style> for one).
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import {
	POSTER_AT,
	posterFrame,
} from "../../../packages/core/templates/poster.ts";

const ROOT = resolve(import.meta.dir, "../../..");
const TEMPLATES = join(ROOT, "packages/core/templates");
export const POSTER_DIR = join(TEMPLATES, "posters");
export const STAMPS_FILE = join(POSTER_DIR, "stamps.json");
const MANIFEST = join(ROOT, "scripts/proof/fixtures/templates/manifest.json");

/** The poster rule, in the stamp so a change of it makes every poster stale. The moment is core's POSTER_AT
 *  (packages/core/templates/poster.ts), the one the projects' posters on the video cards use too (#1957). */
export const POSTER_RULE = `one frame at ${Math.round(POSTER_AT * 100)}% of the document duration, 270 px wide JPEG (quality 4)`;
export { POSTER_AT };
export const POSTER_WIDTH = 270;

interface PairEntry {
	id: string;
	style: string;
	frame: string;
	status: string;
}

export interface Stamp {
	pair: string;
	inputs_sha256: string;
	time_s: number;
	bytes: number;
}

export interface Stamps {
	schema: 1;
	rule: string;
	posters: { [style: string]: Stamp };
}

const read = (file: string) => readFileSync(file, "utf8");

/** The styles on disk: id and the frame they start from (their own file, so this does not import the registry). */
export function styleFiles(): { id: string; frame: string }[] {
	const dir = join(TEMPLATES, "styles");
	return Bun.spawnSync(["ls", dir])
		.stdout.toString()
		.split("\n")
		.filter((f) => f.endsWith(".json"))
		.map((f) => {
			const j = JSON.parse(read(join(dir, f))) as { id: string; frame: string };
			return { id: j.id, frame: j.frame };
		});
}

/** The fixture pair of a style: the pair with its own (default) frame. */
export function pairOf(style: { id: string; frame: string }): PairEntry | null {
	const m = JSON.parse(read(MANIFEST)) as { pairs: PairEntry[] };
	return (
		m.pairs.find((p) => p.style === style.id && p.frame === style.frame) ?? null
	);
}

/**
 * The style fields that are not render inputs (#1732): editing one leaves every poster stamp valid, so it needs no
 * re-render. A field belongs here only when no renderer, planner or fixture reads it. Each is one whole top-level
 * line of the style file, found by its exact key (`pictureInputs` refuses anything else).
 */
export const NON_PICTURE_STYLE_FIELDS = ["card_summary"] as const;

/**
 * The style file as the picture sees it: without the lines of NON_PICTURE_STYLE_FIELDS. The rest stays byte for byte,
 * so a file without those fields hashes as it always did and the stamps made before they existed stay valid. A line
 * is dropped by its exact quoted key at the start of the line (not by a substring: `"card_summary_note"` or a value
 * that mentions the key stays). What is left must parse to the same object minus those keys, otherwise this throws:
 * that catches a value over several lines or a last field (what is left is not JSON) and a same-named key deeper in the file.
 */
export function pictureInputs(styleText: string): string {
	const whole = JSON.parse(styleText) as Record<string, unknown>;
	let text = styleText;
	for (const key of NON_PICTURE_STYLE_FIELDS) {
		if (!Object.hasOwn(whole, key)) continue;
		delete whole[key];
		text = text.replace(
			new RegExp(`^[ \\t]*${JSON.stringify(key)}[ \\t]*:[^\\n]*\\n`, "m"),
			"",
		);
	}
	let left: unknown;
	try {
		left = JSON.parse(text);
	} catch {
		left = undefined;
	}
	if (!isDeepStrictEqual(left, whole))
		throw new Error(
			`style file: ${NON_PICTURE_STYLE_FIELDS.join(", ")} must each be one whole top-level line, and not the last field of the file`,
		);
	return text;
}

/** The hash of what decides the picture: the style text, the frame text and the fixture pair's entry. */
export function hashInputs(inputs: {
	style: string;
	frame: string;
	pair: unknown;
}): string {
	return createHash("sha256")
		.update(
			JSON.stringify({
				rule: POSTER_RULE,
				style: pictureInputs(inputs.style),
				frame: inputs.frame,
				pair: inputs.pair ?? null,
			}),
		)
		.digest("hex");
}

/** What decides the picture, as one hash. */
export function inputsHash(style: { id: string; frame: string }): string {
	const m = JSON.parse(read(MANIFEST)) as { pairs: { id: string }[] };
	const pair = pairOf(style);
	return hashInputs({
		style: read(join(TEMPLATES, "styles", `${style.id}.json`)),
		frame: read(join(TEMPLATES, "frames", `${style.frame}.json`)),
		pair: pair ? m.pairs.find((p) => p.id === pair.id) : null,
	});
}

export function loadStamps(): Stamps {
	return existsSync(STAMPS_FILE)
		? (JSON.parse(read(STAMPS_FILE)) as Stamps)
		: { schema: 1, rule: POSTER_RULE, posters: {} };
}

/** One line per problem; empty when every style has a poster whose stamp matches its inputs. */
export function posterProblems(): string[] {
	const stamps = loadStamps();
	const problems: string[] = [];
	const styles = styleFiles();
	for (const style of styles) {
		const file = join(POSTER_DIR, `${style.id}.jpg`);
		const stamp = stamps.posters[style.id];
		if (!pairOf(style)) {
			problems.push(
				`style ${style.id}: no fixture pair ${style.id}--${style.frame} in the AC-9 manifest to render its poster from`,
			);
			continue;
		}
		if (!existsSync(file) || !stamp) {
			problems.push(
				`style ${style.id}: no poster (render it: bun scripts/proof/lib/style-posters.ts --render --only ${style.id})`,
			);
			continue;
		}
		if (stamp.inputs_sha256 !== inputsHash(style))
			problems.push(
				`style ${style.id}: the poster is stale, its style, frame or fixture changed (re-render: bun scripts/proof/lib/style-posters.ts --render --only ${style.id})`,
			);
		else if (statSync(file).size !== stamp.bytes)
			problems.push(`style ${style.id}: poster.jpg does not match its stamp`);
	}
	for (const id of Object.keys(stamps.posters))
		if (!styles.some((s) => s.id === id))
			problems.push(`poster ${id}: no such style (delete it and its stamp)`);
	return problems;
}

async function render(only: Set<string> | null, workArg?: string) {
	// heavy imports only here, so --check stays fast
	const { startDaemon } = await import("../e2e/daemon.ts");
	const { renderFrames } = await import(
		"../../../apps/server/src/export/render.ts"
	);
	const { fontDirs } = await import("../../../apps/server/src/export/fonts.ts");
	const { exportSources, projectFile } = await import(
		"../../../apps/server/src/export/sources.ts"
	);
	const { buildPair, loadManifest, MANIFEST_FILE } = await import(
		"./template-check.ts"
	);
	const { cli } = await import("./cli.ts");
	const { run, lastLines, ToolError } = await import("./exec.ts");
	const { addonsDir } = await import("../../../packages/core/addons/index.ts");

	const work = workArg
		? resolve(workArg)
		: mkdtempSync(join(tmpdir(), "current-posters."));
	mkdirSync(work, { recursive: true });
	const manifest = loadManifest(MANIFEST_FILE);
	const fixtures = dirname(MANIFEST_FILE);
	// the daemon starts with an empty data folder; HyperFrames is this machine's addon, as scripts/proof.sh has it
	process.env.FISHCUT_ADDONS_DIR = addonsDir();
	const daemon = await startDaemon();
	// the CLI subprocesses of buildPair reach this daemon
	process.env.FISHCUT_SOCKET = daemon.socket;
	const stamps = loadStamps();
	stamps.rule = POSTER_RULE;
	mkdirSync(POSTER_DIR, { recursive: true });
	try {
		for (const style of styleFiles()) {
			if (only && !only.has(style.id)) continue;
			const entry = pairOf(style);
			const pair = manifest.pairs.find((p) => p.id === entry?.id);
			if (!pair) throw new ToolError(`style ${style.id} has no fixture pair`);
			const dir = join(work, pair.id);
			console.error(`poster ${style.id}: building ${pair.id}`);
			const project = await buildPair(pair, fixtures, dir, (l) =>
				console.error(l),
			);
			const shown = await cli(["--project", project, "show", "--doc"]);
			if (!shown.ok)
				throw new ToolError(`show --doc: ${shown.text.slice(-200)}`);
			const doc = (
				shown.json as {
					doc: import("../../../packages/core/document/index.ts").VideoDocument;
				}
			).doc;
			const fps = doc.canvas.fps.num / doc.canvas.fps.den;
			const frame = posterFrame(doc);
			if (frame === null)
				throw new ToolError(`poster ${style.id}: the fixture has no frames`);
			const sources = exportSources(doc, (m) => projectFile(project, m));
			const mkv = join(dir, "poster.mkv");
			await renderFrames({
				doc,
				sources: sources.visual,
				fontDirs: fontDirs(project),
				mode: "export",
				kind: "lossless",
				out: mkv,
				frames: [frame],
				workDir: join(dir, "render-poster"),
			});
			const out = join(POSTER_DIR, `${style.id}.jpg`);
			const r = await run([
				FFMPEG,
				"-hide_banner",
				"-v",
				"error",
				"-y",
				"-i",
				mkv,
				"-frames:v",
				"1",
				"-vf",
				`scale=${POSTER_WIDTH}:-2:flags=lanczos`,
				"-q:v",
				"4",
				out,
			]);
			if (r.code !== 0)
				throw new ToolError(`poster ${style.id}: ${lastLines(r.stderr)}`);
			stamps.posters[style.id] = {
				pair: pair.id,
				inputs_sha256: inputsHash(style),
				time_s: Math.round((frame / fps) * 1000) / 1000,
				bytes: statSync(out).size,
			};
			console.error(
				`poster ${style.id}: ${stamps.posters[style.id]?.bytes} bytes at ${stamps.posters[style.id]?.time_s}s`,
			);
		}
	} finally {
		await daemon.stop();
		if (!workArg) rmSync(work, { recursive: true, force: true });
	}
	const sorted = Object.fromEntries(
		Object.entries(stamps.posters).sort(([a], [b]) => a.localeCompare(b)),
	);
	writeFileSync(
		STAMPS_FILE,
		`${JSON.stringify({ ...stamps, posters: sorted }, null, "\t")}\n`,
	);
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			check: { type: "boolean" },
			render: { type: "boolean" },
			only: { type: "string" },
			work: { type: "string" },
		},
	});
	if (values.render) {
		await render(
			values.only ? new Set(values.only.split(",")) : null,
			values.work,
		);
		const problems = posterProblems();
		for (const p of problems) console.log(`problem: ${p}`);
		process.exit(problems.length === 0 ? 0 : 1);
	}
	const problems = posterProblems();
	for (const p of problems) console.log(p);
	console.log(
		problems.length === 0
			? `posters ok: ${styleFiles().length} styles`
			: `${problems.length} poster problems`,
	);
	process.exit(problems.length === 0 ? 0 : 1);
}
