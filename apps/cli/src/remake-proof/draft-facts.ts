import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Runner } from "../capcut-proof/types.ts";
import type { TextOut } from "./metrics.ts";

// What the checks read from a draft: `capcut show --json` (tracks, 조각, times, text) and the project `capcut import`
// makes of it (the 에셋 of each 조각: text colour and stroke, the sound file and whether CapCut calls it music or sound).
// Both are read-only commands; the import goes into a new folder under the run folder.

export interface AudioFact {
	readonly id: string;
	readonly at_us: number;
	readonly duration_us: number;
	readonly source_in_us: number;
	/** The source range's end; with `source_in_us` and `duration_us` it gives the playing speed (field-map: speed = source length / length). */
	readonly source_out_us?: number;
	/** 음높이 유지: false means the pitch follows the speed (resampling). */
	readonly keep_pitch?: boolean;
	readonly volume?: number;
	readonly fade_in_us?: number;
	readonly fade_out_us?: number;
	readonly role: "bgm" | "sfx" | "other";
	readonly name: string;
	readonly file: string | undefined;
}

export interface DraftFacts {
	readonly name: string;
	readonly canvas: { width: number; height: number };
	/** `type:count` per track in track order, e.g. `visual:2`. */
	readonly tracks: readonly string[];
	readonly segments: number;
	readonly byKind: Readonly<Record<string, number>>;
	readonly texts: readonly (TextOut & { id: string })[];
	/** A text-looking 조각 whose 에셋 is not text (a baked picture). */
	readonly baked_text: number;
	readonly audio: readonly AudioFact[];
	readonly videos: readonly {
		id: string;
		at_us: number;
		duration_us: number;
		name: string;
	}[];
	readonly project: string;
}

interface ShowSegment {
	id: string;
	kind: string;
	at_us: number;
	duration_us: number;
	source_in_us?: number;
	name?: string;
	text?: string;
	props?: { x?: number; y?: number };
}
interface ShowJson {
	name: string;
	canvas: { width: number; height: number };
	tracks: { type: string; segments: ShowSegment[] }[];
}
interface Doc {
	assets: {
		id: string;
		kind: string;
		name?: string;
		props?: Record<string, unknown>;
		source?: { path?: string; root?: string };
		capcut?: { type?: string };
	}[];
	tracks: {
		segments: {
			id: string;
			asset_id?: string;
			props?: Record<string, unknown>;
			source?: { in_us?: number; out_us?: number };
		}[];
	}[];
}

const json = (text: string) =>
	JSON.parse(text.slice(text.indexOf("{"))) as unknown;

export async function showDraft(
	draft: string,
	run: Runner,
	root: string,
	env: Readonly<Record<string, string>>,
): Promise<ShowJson> {
	const r = await run(
		[join(root, "fishcut"), "capcut", "show", draft, "--json"],
		{
			cwd: root,
			env,
			timeoutMs: 120_000,
		},
	);
	if (r.code !== 0)
		throw new Error(
			`capcut show failed: ${(r.stderr || r.stdout).slice(0, 300)}`,
		);
	return json(r.stdout) as ShowJson;
}

/** `capcut import <draft> --out <project>`; returns the project folder. */
export async function importDraft(
	draft: string,
	project: string,
	run: Runner,
	root: string,
	env: Readonly<Record<string, string>>,
): Promise<{
	project: string;
	segments: number;
	byKind: Record<string, number>;
}> {
	const r = await run(
		[
			join(root, "fishcut"),
			"capcut",
			"import",
			draft,
			"--out",
			project,
			"--json",
		],
		{
			cwd: root,
			env,
			timeoutMs: 300_000,
		},
	);
	if (r.code !== 0)
		throw new Error(
			`capcut import failed: ${(r.stderr || r.stdout).slice(0, 300)}`,
		);
	const parsed = json(r.stdout) as {
		segments: number;
		byKind: Record<string, number>;
	};
	return { project, segments: parsed.segments, byKind: parsed.byKind };
}

/** Facts of a draft; `project` is a new folder for the import. */
export async function readDraftFacts(
	draft: string,
	project: string,
	run: Runner,
	root: string,
	env: Readonly<Record<string, string>>,
): Promise<DraftFacts> {
	const show = await showDraft(draft, run, root, env);
	const imported = await importDraft(draft, project, run, root, env);
	const doc = JSON.parse(
		readFileSync(join(project, "document.json"), "utf8"),
	) as Doc;
	const assetOf = new Map<string, Doc["assets"][number]>();
	const assetOfSegment = new Map<string, Doc["assets"][number]>();
	const animIn = new Map<string, string>();
	const docSegment = new Map<
		string,
		Doc["tracks"][number]["segments"][number]
	>();
	for (const a of doc.assets) assetOf.set(a.id, a);
	for (const t of doc.tracks)
		for (const s of t.segments) {
			const a = s.asset_id ? assetOf.get(s.asset_id) : undefined;
			if (a) assetOfSegment.set(s.id, a);
			docSegment.set(s.id, s);
			const anim = s.props?.animation_in;
			if (typeof anim === "string" && anim !== "") animIn.set(s.id, anim);
		}
	const texts: (TextOut & { id: string })[] = [];
	const audio: AudioFact[] = [];
	const videos: DraftFacts["videos"][number][] = [];
	let baked = 0;
	for (const t of show.tracks)
		for (const s of t.segments) {
			const a = assetOfSegment.get(s.id);
			if (s.kind === "text") {
				if (a?.kind !== "text") {
					baked++;
					continue;
				}
				const p = a.props ?? {};
				texts.push({
					id: s.id,
					at_us: s.at_us,
					duration_us: s.duration_us,
					text: typeof p.text === "string" ? p.text : (s.text ?? ""),
					x: s.props?.x ?? 0,
					y: s.props?.y ?? 0,
					colour: typeof p.color === "string" ? p.color.toLowerCase() : null,
					stroke_width: typeof p.stroke_width === "number" ? p.stroke_width : 0,
					anim_in: animIn.get(s.id) ?? null,
				});
			} else if (s.kind === "audio") {
				const path = a?.source?.path;
				const d = docSegment.get(s.id);
				const num = (v: unknown) =>
					typeof v === "number" && Number.isFinite(v) ? v : undefined;
				audio.push({
					id: s.id,
					at_us: s.at_us,
					duration_us: s.duration_us,
					source_in_us: s.source_in_us ?? 0,
					source_out_us: num(d?.source?.out_us),
					keep_pitch: d?.props?.keep_pitch !== false,
					volume: num(d?.props?.volume),
					fade_in_us: num(d?.props?.fade_in_us),
					fade_out_us: num(d?.props?.fade_out_us),
					role:
						a?.capcut?.type === "music"
							? "bgm"
							: a?.capcut?.type === "sound"
								? "sfx"
								: "other",
					name: s.name ?? a?.name ?? "",
					file: path
						? isAbsolute(path) || a?.source?.root !== "project"
							? path
							: join(project, path)
						: undefined,
				});
			} else if (
				s.kind === "video" ||
				s.kind === "image" ||
				s.kind === "photo"
			) {
				videos.push({
					id: s.id,
					at_us: s.at_us,
					duration_us: s.duration_us,
					name: s.name ?? "",
				});
			}
		}
	return {
		name: show.name,
		canvas: show.canvas,
		tracks: show.tracks.map((t) => `${t.type}:${t.segments.length}`),
		segments: imported.segments,
		byKind: imported.byKind,
		texts,
		baked_text: baked,
		audio,
		videos,
		project,
	};
}
