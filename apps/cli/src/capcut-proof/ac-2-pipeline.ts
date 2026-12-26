import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { researchRoot } from "@fishcut/core/research-root";
import type { CompareResult } from "./ac-2-thresholds.ts";
import type { Runner } from "./types.ts";

// AC-2 steps: import a test draft, export it at the golden's settings, compare two files, and the broken controls.
// Every command goes through the injected Runner (tests use a fake; the real run needs the throwaway daemon).

export const TESTSET_FILE = "scripts/capcut-proof/testset/testset.json";
const SHIFT_US = 33_333; // 1 frame at 30 fps
const RENDER_TIMEOUT_MS = 15 * 60_000;
const GOLDEN_SETTINGS = [
	"--codec",
	"h264",
	"--fps",
	"30",
	"--bitrate",
	"higher",
];

export interface TestDraft {
	readonly tag: string;
	readonly name: string;
	readonly seconds: number;
}
export interface TestSet {
	readonly drafts: readonly TestDraft[];
	readonly compare_with_golden: readonly string[];
	/** How many drafts are compared with a golden; the run must compare exactly this many. */
	readonly expected_compare_count: number;
}

/** The test set; throws when it would let AC-2 compare nothing or fewer drafts than it promises. */
export function loadTestSet(root: string): TestSet {
	const set = JSON.parse(
		readFileSync(join(root, TESTSET_FILE), "utf8"),
	) as TestSet;
	const tags = new Set((set.drafts ?? []).map((d) => d.tag));
	const compare = set.compare_with_golden;
	if (!Array.isArray(compare) || compare.length === 0)
		throw new Error(
			`${TESTSET_FILE}: compare_with_golden is empty (zero drafts compared is a FAIL)`,
		);
	if (new Set(compare).size !== compare.length)
		throw new Error(`${TESTSET_FILE}: compare_with_golden lists a tag twice`);
	const unknown = compare.filter((t) => !tags.has(t));
	if (unknown.length > 0)
		throw new Error(
			`${TESTSET_FILE}: compare_with_golden names tags that are not in drafts: ${unknown.join(", ")}`,
		);
	if (set.expected_compare_count !== compare.length)
		throw new Error(
			`${TESTSET_FILE}: expected_compare_count is ${String(set.expected_compare_count)} but compare_with_golden has ${compare.length}`,
		);
	return set;
}

export const defaultDraftsDir = (env = process.env) =>
	env.FISHCUT_CAPCUT_DRAFTS ??
	join(homedir(), "Movies/CapCut/User Data/Projects/com.lveditor.draft");

export const defaultGoldenDir = (root: string, env = process.env) =>
	env.FISHCUT_CAPCUT_GOLDEN_DIR ?? join(researchRoot(root), "capcut-golden");

export { sha256FileSync as sha256File };

export interface GoldenEntry {
	readonly tag: string;
	readonly file?: string;
	readonly sha256?: string;
	readonly draft_facts?: { sha256?: string };
	/** What golden-manifest.py found wrong with this file (size, fps, length, no audio ...). Any entry here refuses it. */
	readonly problems?: readonly string[];
	/** Where the file came from: the container tags ffprobe read and whether they name Fishcut as the maker. */
	readonly provenance?: {
		readonly made_by_fishcut?: boolean;
		readonly tags?: Record<string, string>;
	};
}

/** What `golden-manifest.py` wrote, or undefined when there is no manifest. */
export function loadManifest(goldenDir: string): GoldenEntry[] | undefined {
	const file = join(goldenDir, "manifest.json");
	if (!existsSync(file)) return undefined;
	const raw = JSON.parse(readFileSync(file, "utf8")) as {
		goldens?: GoldenEntry[];
		problems?: string[];
		capcut?: { version?: string };
	};
	return raw.goldens ?? [];
}

export type GoldenState =
	| { readonly ok: true; readonly file: string }
	| { readonly ok: false; readonly reason: string };

/**
 * A golden counts only when its manifest entry names a file whose sha256 matches and the draft it was exported from
 * still has the same `draft_info.json` hash. Anything else is a reason the draft has no usable golden.
 */
export function goldenState(
	tag: string,
	draftName: string,
	goldenDir: string,
	manifest: readonly GoldenEntry[] | undefined,
	draftsDir: string,
	/** sha256 of Fishcut's own render of this draft: a golden with the same bytes is Fishcut compared with itself. */
	ownRenderSha256?: string,
): GoldenState {
	const entry = manifest?.find((e) => e.tag === tag);
	if (!entry?.file || !entry.sha256)
		return { ok: false, reason: `missing golden ${tag}` };
	if ((entry.problems ?? []).length > 0)
		return {
			ok: false,
			reason: `golden ${tag} has manifest problems: ${(entry.problems ?? []).join("; ")}`,
		};
	if (entry.provenance === undefined)
		return {
			ok: false,
			reason: `golden ${tag} has no provenance in the manifest (rerun scripts/capcut-proof/testset/golden-manifest.py)`,
		};
	if (entry.provenance.made_by_fishcut !== false)
		return {
			ok: false,
			reason: `golden ${tag} was not made by CapCut (manifest provenance says Fishcut or does not say)`,
		};
	if (ownRenderSha256 !== undefined && ownRenderSha256 === entry.sha256)
		return {
			ok: false,
			reason: `golden ${tag} is byte-identical to Fishcut's own render, not a CapCut export`,
		};
	const file = join(goldenDir, entry.file);
	if (!existsSync(file)) return { ok: false, reason: `missing golden ${tag}` };
	if (sha256FileSync(file) !== entry.sha256)
		return {
			ok: false,
			reason: `golden ${tag} differs from its manifest hash (${entry.file})`,
		};
	const info = join(draftsDir, draftName, "draft_info.json");
	if (!existsSync(info))
		return {
			ok: false,
			reason: `draft ${draftName} is not in the CapCut folder`,
		};
	if (entry.draft_facts?.sha256 !== sha256FileSync(info))
		return {
			ok: false,
			reason: `draft ${draftName} changed after golden ${tag} was exported (draft_info.json hash)`,
		};
	return { ok: true, file };
}

export interface Step {
	readonly ok: boolean;
	readonly ms: number;
	readonly error?: string;
}

const tail = (text: string) => text.trim().split("\n").slice(-3).join(" | ");

export class Pipeline {
	constructor(
		readonly root: string,
		readonly run: Runner,
		/** The throwaway daemon's variables (ac-2-env.ts); empty when the caller's environment already has them. */
		readonly env: Readonly<Record<string, string>> = {},
	) {}
	private cli(...args: string[]): string[] {
		return [join(this.root, "fishcut"), ...args];
	}

	/** `./fishcut capcut import <draft> --out <project>` (reads the draft, no daemon). */
	async importDraft(draftDir: string, project: string): Promise<Step> {
		const r = await this.run(
			this.cli("capcut", "import", draftDir, "--out", project),
			{
				cwd: this.root,
				env: this.env,
				timeoutMs: 5 * 60_000,
			},
		);
		if (r.code !== 0)
			return {
				ok: false,
				ms: r.ms,
				error: `import failed: ${tail(r.stderr || r.stdout)}`,
			};
		// The document id is derived from the draft, so the same draft imported twice (noise and control projects)
		// would clash in one daemon (project_id_conflict). A throwaway project gets its own id.
		const file = join(project, "document.json");
		const doc = JSON.parse(readFileSync(file, "utf8")) as { id: string };
		doc.id = randomUUID();
		writeFileSync(file, `${JSON.stringify(doc)}\n`);
		return { ok: true, ms: r.ms };
	}

	/** Render a CapCut draft through the product command, retaining its imported project and movie. */
	async renderDraft(draftDir: string, project: string): Promise<Step> {
		const r = await this.run(
			this.cli(
				"capcut",
				"render",
				draftDir,
				"--project-out",
				project,
				"--out",
				join(project, "exports", "render.mp4"),
				...GOLDEN_SETTINGS,
			),
			{ cwd: this.root, env: this.env, timeoutMs: RENDER_TIMEOUT_MS },
		);
		return r.code === 0
			? { ok: true, ms: r.ms }
			: {
					ok: false,
					ms: r.ms,
					error: `render failed: ${tail(r.stderr || r.stdout)}`,
				};
	}

	/** `./fishcut export` at the golden's settings (h264 mp4, 30 fps, higher bitrate, the document's own size). */
	async exportProject(project: string, out: string): Promise<Step> {
		const r = await this.run(
			this.cli(
				"export",
				"--project",
				project,
				"--out",
				out,
				"--container",
				"mp4",
				...GOLDEN_SETTINGS,
				"--wait",
			),
			{ cwd: this.root, env: this.env, timeoutMs: RENDER_TIMEOUT_MS },
		);
		return r.code === 0
			? { ok: true, ms: r.ms }
			: {
					ok: false,
					ms: r.ms,
					error: `export failed: ${tail(r.stderr || r.stdout)}`,
				};
	}

	/** `./fishcut compare --json a b`: a = Fishcut render, b = golden (or the other render). */
	async compare(
		a: string,
		b: string,
	): Promise<{ result?: CompareResult; ms: number; error?: string }> {
		const r = await this.run(this.cli("compare", a, b, "--json"), {
			cwd: this.root,
			env: this.env,
			timeoutMs: 10 * 60_000,
		});
		try {
			return { result: JSON.parse(r.stdout) as CompareResult, ms: r.ms };
		} catch {
			return {
				ms: r.ms,
				error: `compare gave no JSON: ${tail(r.stderr || r.stdout)}`,
			};
		}
	}

	async apply(project: string, commands: unknown): Promise<Step> {
		const r = await this.run(
			this.cli(
				"apply",
				"--project",
				project,
				"--actor",
				"system",
				JSON.stringify(commands),
			),
			{ cwd: this.root, env: this.env, timeoutMs: 120_000 },
		);
		return r.code === 0
			? { ok: true, ms: r.ms }
			: {
					ok: false,
					ms: r.ms,
					error: `apply failed: ${tail(r.stderr || r.stdout)}`,
				};
	}
}

// ------------------------------------------------------------------ controls

export interface ControlPlan {
	readonly name: string;
	/** Commands for `./fishcut apply`, or why this draft has nothing to break that way. */
	readonly commands?: readonly unknown[];
	readonly notApplicable?: string;
}

interface DocSegment {
	id: string;
	kind: string;
	at_us: number;
	duration_us: number;
	asset_id: string;
	props?: Record<string, unknown>;
}
interface DocTrack {
	id: string;
	type: string;
	main?: { magnet?: boolean } | null;
	segments: DocSegment[];
}
interface DocShape {
	tracks: DocTrack[];
	assets: { id: string; kind: string; props?: Record<string, unknown> }[];
}

export const CONTROL_NAMES = [
	"shift-1-frame",
	"scale-5-percent",
	"volume-minus-6-db",
	"mute-one-sound",
	"drop-one-text",
] as const;

/**
 * Three small breakages of an imported project, each as commands: one 조각 one frame later, one scaled by 5 percent,
 * the sound of one 조각 6 dB quieter, plus two that cover failures the three do not: the sound of one 조각 muted and one
 * text removed (only drafts with sound or text). Opacity is left out until the renderer draws it fully: at 90 percent
 * it moved SSIM by under 0.01 on most drafts (docs/capcut/thresholds.md). The longest suitable 조각 is the one that is
 * changed, so the change is as visible as the draft allows.
 */
export function planControls(doc: DocShape): ControlPlan[] {
	const all = doc.tracks.flatMap((t) => t.segments.map((s) => ({ t, s })));
	const longest = (kinds: readonly string[]) =>
		all
			.filter((x) => kinds.includes(x.s.kind))
			.sort((a, b) => b.s.duration_us - a.s.duration_us)[0];
	const visual = longest(["video", "image"]);
	const text = longest(["text"]);
	// moving a 조각 later must not run into the next one on its track, so the shift takes the longest 조각 that ends its track
	const shifted = all
		.filter(
			(x) =>
				["video", "image"].includes(x.s.kind) &&
				x.t.segments.every((o) => o.at_us <= x.s.at_us),
		)
		.sort((a, b) => b.s.duration_us - a.s.duration_us)[0];
	const withSound = all
		.filter(
			(x) =>
				x.s.kind === "audio" ||
				(x.s.kind === "video" &&
					doc.assets.find((a) => a.id === x.s.asset_id)?.props?.has_audio ===
						true),
		)
		.sort((a, b) => b.s.duration_us - a.s.duration_us)[0];
	const none = (what: string): Pick<ControlPlan, "notApplicable"> => ({
		notApplicable: `no ${what} in this draft`,
	});
	const plans: ControlPlan[] = [];
	if (!shifted)
		plans.push({ name: CONTROL_NAMES[0], ...none("video or picture") });
	else {
		const unmagnet =
			shifted.t.main?.magnet === true
				? [
						{
							type: "track.set_main",
							params: { track_id: shifted.t.id, magnet: false },
						},
					]
				: [];
		plans.push({
			name: CONTROL_NAMES[0],
			commands: [
				...unmagnet,
				{
					type: "segment.move",
					params: {
						segment_id: shifted.s.id,
						at_us: shifted.s.at_us + SHIFT_US,
					},
				},
			],
		});
	}
	const sx = Number(visual?.s.props?.scale_x ?? 1);
	const sy = Number(visual?.s.props?.scale_y ?? 1);
	plans.push(
		visual
			? {
					name: CONTROL_NAMES[1],
					commands: [
						{
							type: "segment.set_transform",
							params: {
								segment_id: visual.s.id,
								props: { scale_x: sx * 1.05, scale_y: sy * 1.05 },
							},
						},
					],
				}
			: { name: CONTROL_NAMES[1], ...none("video or picture") },
	);
	plans.push(
		withSound
			? {
					name: CONTROL_NAMES[2],
					commands: [
						{
							type: "segment.set_audio",
							params: {
								segment_id: withSound.s.id,
								// -6 dB is a factor of 0.501
								props: {
									volume: Number(withSound.s.props?.volume ?? 1) * 0.501,
								},
							},
						},
					],
				}
			: { name: CONTROL_NAMES[2], ...none("sound") },
	);
	plans.push(
		withSound
			? {
					name: CONTROL_NAMES[3],
					commands: [
						{
							type: "segment.set_audio",
							params: { segment_id: withSound.s.id, props: { volume: 0 } },
						},
					],
				}
			: { name: CONTROL_NAMES[3], ...none("sound") },
	);
	plans.push(
		text
			? {
					name: CONTROL_NAMES[4],
					commands: [
						{ type: "segment.delete", params: { segment_id: text.s.id } },
					],
				}
			: { name: CONTROL_NAMES[4], ...none("text") },
	);
	return plans;
}

export function readDoc(project: string): DocShape {
	return JSON.parse(
		readFileSync(join(project, "document.json"), "utf8"),
	) as DocShape;
}

export function ensureDir(dir: string): string {
	mkdirSync(dir, { recursive: true });
	return dir;
}

export function fileBytes(file: string): number {
	return existsSync(file) ? statSync(file).size : 0;
}

export function writeJson(file: string, value: unknown): void {
	writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
