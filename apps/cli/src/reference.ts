// `reference` (glossary 레퍼런스, #904): put a video into the project as a reference (from a file, or by 내려받기 of a
// link; never on a track, never in the export), list the references, and run the analysis job that leaves 편집점 and 전사 notes on the reference's own
// time, and the 소리 분리 job that splits its sound into 말소리 and 배경음 and leaves 효과음 후보 notes. The notes
// themselves are read and changed with `notes --reference R`; a span note (`notes add --end`) holds a hypothesis
// about a span, and `reference compare <note>` puts that span next to the same length of the timeline (glossary
// 구간 노트, 구간 비교).
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
	type Asset,
	type Note,
	referenceAssets,
	referenceNotes,
	spanCompare,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	type AnalysisRecord,
	type BgmRecord,
	causeText,
	cleanFacts,
	factsFromInfo,
	guessOf,
	readCut,
	replaceControlChars,
	type SfxMatchReport,
} from "@fishcut/core/providers";
import { type DaemonClient, expectOk, failure } from "./client.ts";
import { noteLine, type Output, secondsToUs } from "./review.ts";

const seconds = (us: unknown) =>
	typeof us === "number" ? `${(us / 1e6).toFixed(2)}s` : "?";

/** Remote text can hold terminal escapes; print every control character as a space. */
const printable = replaceControlChars;

/** yt-dlp's `--write-info-json` name for a file: `<stem>.info.json` next to it. */
const infoFileOf = (file: string) =>
	join(dirname(file), `${basename(file, extname(file))}.info.json`);

/**
 * The source facts `reference download` keeps (title, uploader, channel, upload date, views, license, the platform's
 * music tag, the page link), read from a yt-dlp info file next to a file given to `reference add`. The 원곡 job reads
 * the title and the music tag as evidence (#1441: without them a cover resolves to the wrong song). No info file, or
 * one that is not yt-dlp's, means no facts; the file itself still goes in.
 */
export function siblingInfoFacts(
	file: string,
	notice?: (line: string) => void,
): { [key: string]: string | number } | undefined {
	const path = infoFileOf(file);
	if (!existsSync(path)) return undefined;
	let facts: ReturnType<typeof factsFromInfo>;
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
		facts = cleanFacts(factsFromInfo(raw, ""), "");
	} catch (error) {
		notice?.(
			`${path} cannot be read, so the reference goes in without its title and source (${causeText(error)})`,
		);
		return undefined;
	}
	const { duration_s: _length, source_url, ...rest } = facts;
	const out: { [key: string]: string | number } = { ...rest };
	if (source_url) out.source_url = source_url;
	return Object.keys(out).length > 0 ? out : undefined;
}

function referenceLine(doc: VideoDocument, m: Asset): string {
	const notes = referenceNotes(doc, m.id);
	const made = notes.filter((n) => n.author === "system").length;
	const p = m.props;
	const from = [p.channel ?? p.uploader, p.upload_date, p.source_url]
		.filter((v) => typeof v === "string")
		.map(printable)
		.join(" ");
	const split =
		typeof p.vocals_path === "string" && typeof p.background_path === "string"
			? `; 소리 분리 ${printable(p.vocals_path)} ${printable(p.background_path)}`
			: "";
	return `${m.id} ${seconds(p.duration_us).padStart(8)} ${printable(m.name ?? m.source?.path ?? "")} (${notes.length} note${notes.length === 1 ? "" : "s"}, ${made} from analysis${split})${from ? ` from ${from}` : ""}`;
}

/** `reference bgm-record` without --json: the song, then where in it the reference plays and how. */
export function bgmSummary(id: string, r: BgmRecord): string {
	const range = (a: number, b: number) => `${seconds(a)}-${seconds(b)}`;
	const lines = [
		`원곡 of ${printable(id)}: ${r.song.status === "unidentified" ? "not identified" : `"${printable(r.song.title)}" by ${printable(r.song.artist || "?")} (${r.song.status})`}`,
		...r.song.evidence.map(
			(e) => `  evidence ${e.source}: ${printable(e.text)}`,
		),
	];
	if (r.audio)
		lines.push(
			`audio ${printable(r.audio.source_url)} (${seconds(r.audio.duration_us)}, ${r.audio.sha256 ? r.audio.sha256.slice(0, 12) : "no hash"}, asset ${r.audio.asset_id ?? "?"})`,
		);
	if (r.segment) {
		const g = r.segment;
		lines.push(
			`in-song segment (${g.status}, ${g.method}, confidence ${g.confidence}): song ${range(g.original_start_us, g.original_end_us)} = reference ${range(g.reference_start_us, g.reference_end_us)}, speed ${g.speed}x${g.pitch_shift_semitones ? `, ${g.pitch_shift_semitones} semitones` : ""}, matched with ${printable(g.matched_with)}`,
		);
	}
	if (r.usage && r.usage.gain_db !== null)
		lines.push(
			`usage: ${r.usage.gain_db} dB against the original, fade in ${seconds(r.usage.fade_in_us)}, fade out ${seconds(r.usage.fade_out_us)}, ducking ${r.usage.ducking_db ?? 0} dB under speech (${r.usage.ducking.length} lines)`,
		);
	lines.push(...r.trail.map((t) => `  trail: ${printable(t)}`));
	return lines.join("\n");
}

/** `reference record` without --json: counts first, then one line per caption, sound, 컷 and the music. */
export function recordSummary(id: string, r: AnalysisRecord): string {
	const range = (a: number, b: number) => `${seconds(a)}-${seconds(b)}`;
	const lines = [
		`analysis record of ${printable(id)} (${r.provider} ${printable(r.provider_version ?? "?")}, ${seconds(r.source.duration_us)}): ${r.shots.length} shots, ${r.captions.length} captions, ${r.sfx.length} sfx events, ${r.music ? `music ${r.music.tempo_bpm ?? "?"} bpm with ${r.music.beats_us.length} beats` : "no music"}, ${r.speech.length} speech lines`,
		...r.shots.map(
			(s) =>
				`shot ${s.index} ${range(s.start_us, s.end_us)} ${printable(readCut(s).kind ?? "?")}${guessOf(s) === "unsettled" ? " (unsettled)" : ""} ${printable(s.framing.shot_size ?? "?")} camera ${printable(s.camera.motion ?? "?")}`,
		),
		...r.captions.map(
			(c) =>
				`caption ${printable(c.id)} ${range(c.start_us, c.end_us)} ${printable(c.text)} [in ${printable(c.anim_in?.kind ?? "-")}, fill ${printable(c.style.fill ?? "-")}${c.style.stroke ? `, stroke ${printable(c.style.stroke)}` : ""}]`,
		),
		...r.sfx.map(
			(e) =>
				`sfx ${seconds(e.at_us)} ${printable(e.type)}${e.anchor ? ` on ${printable(e.anchor)}` : ""}`,
		),
	];
	const match = r.music?.recognition?.matches.find((m) => m.matched);
	if (match)
		lines.push(
			`song ${printable(match.title ?? "?")} - ${printable(match.artist ?? "?")}`,
		);
	return lines.join("\n");
}

/** `reference sfx` after the job: counts per source, then one line per event with what it landed on and the chosen sound. */
export function sfxMatchSummary(r: SfxMatchReport): string {
	const n = r.matches.length;
	const per = Object.entries(r.counts)
		.map(([k, v]) => `${k} ${v}`)
		.join(", ");
	return [
		`sfx match (${printable(r.model)}): ${n} events, ${r.good} good enough (audio_sim >= ${r.rules.good_enough}); from ${per}`,
		...r.matches.map((m) => {
			const c = m.chosen;
			const a = m.anchor;
			const on =
				a.kind === "none"
					? "no anchor"
					: `${printable(a.kind)} ${(a.offset_us ?? 0) >= 0 ? "+" : ""}${Math.round((a.offset_us ?? 0) / 1000)}ms`;
			const how = c
				? `${printable(c.source)} ${printable(c.id)} "${printable(c.label)}" score ${c.score.toFixed(2)} sim ${c.audio_sim.toFixed(2)}${c.good_enough ? "" : " (weak)"} [${printable(c.license)}]`
				: "no sound found";
			return `sfx ${seconds(m.event.at_us)} ${printable(m.event.type)} (${m.event.evidence}) on ${on} -> ${how}`;
		}),
	].join("\n");
}

/** `reference previz` after the job: one line per clip with its size, frames, how the cut was read and how close the drawn wrists land. */
export function previzSummary(r: {
	readonly folder?: string;
	readonly cuts: readonly {
		readonly shot_id: string;
		readonly file: string;
		readonly frames: number;
		readonly fps: number;
		readonly w: number;
		readonly h: number;
		readonly plan: {
			readonly kind: string;
			readonly hands: number;
			readonly objects: readonly { readonly kind: string }[];
			readonly camera: { readonly handheld: boolean };
			readonly background: string;
		};
		readonly wrist_error?: { readonly median: number | null };
	}[];
}): string {
	return [
		`previz: ${r.cuts.length} clips in ${printable(r.folder ?? "")}`,
		...r.cuts.map((c) => {
			const objects = c.plan.objects.map((o) => printable(o.kind)).join(",");
			const err = c.wrist_error?.median;
			return `previz ${printable(c.shot_id)} ${c.w}x${c.h} ${c.frames} frames at ${c.fps} fps (${printable(c.plan.kind)}, ${c.plan.hands} hands, ${objects || "no props"}, ${printable(c.plan.background)}${c.plan.camera.handheld ? ", handheld" : ""}${typeof err === "number" ? `, wrists off by ${err.toFixed(2)}` : ""}) -> ${printable(c.file)}`;
		}),
	].join("\n");
}

export interface ReferenceOptions {
	readonly params?: { readonly [key: string]: unknown };
	readonly actor?: string;
	readonly group?: string;
	readonly label?: string;
	/** `reference compare`: where the timeline side starts, in seconds (default: the span's own start). */
	readonly at?: string;
	/** `reference previz`: the shots to draw, comma separated (`5,21,8-10` or `shot_005,shot_021`). */
	readonly shots?: string;
	/** A line for the person that is not the result. */
	readonly notice?: (line: string) => void;
}

/** The subcommands that are one job on one reference, and the job's type. */
const REFERENCE_JOBS = new Map([
	["analyze", "reference.analyze"],
	["separate", "reference.separate"],
	["bgm", "reference.bgm"],
	["survey", "reference.survey"],
	["moments", "reference.moments"],
	["tiles", "reference.tiles"],
	["review-prepare", "reference.review.prepare"],
	["review-apply", "reference.review.apply"],
]);

/**
 * `reference list`, `reference record <id>` (the 분석 기록; reads only), `reference add <file>`, `reference download <url>`, `reference analyze <id>`, `reference sfx <id>`, `reference previz <id> --shots ...`, `reference separate
 * <id>` (the last three return the job request for the caller), `reference compare <span-note> [--at <seconds>]`
 * (glossary 구간 비교; reads only).
 */
export async function runReference(
	args: readonly string[],
	o: ReferenceOptions,
	client: DaemonClient,
	base: string,
	cwdPath: (input: string) => string,
): Promise<Output | { readonly job: { type: string; params: object } }> {
	const [sub = "list", target] = args;
	/** The reference id the subcommand names after its own name. */
	const referenceId = (): string => {
		if (!target)
			throw failure("usage", `reference ${sub} needs a reference id`, {
				next: ["reference", "list"],
			});
		return target;
	};
	// a job on one reference, which the daemon checks (reviewer for review-apply, the range for tiles); nothing is filled in here
	const jobType = REFERENCE_JOBS.get(sub);
	if (jobType !== undefined)
		return {
			job: {
				type: jobType,
				params: { ...(o.params ?? {}), reference_id: referenceId() },
			},
		};
	if (sub === "list") {
		const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
		const refs = referenceAssets(doc);
		return {
			value: {
				ok: true,
				references: refs.map((m) => ({
					...m,
					notes: referenceNotes(doc, m.id).length,
				})),
			},
			human:
				refs.map((m) => referenceLine(doc, m)).join("\n") || "no references",
		};
	}
	if (sub === "add") {
		if (!target)
			throw failure("usage", "reference add needs a video file", {
				next: ["--help"],
			});
		const file = cwdPath(target);
		if (!existsSync(file) || !statSync(file).isFile())
			throw failure("not_found", `${file} is not a file`);
		const imported = expectOk(
			await client.upload(
				`${base}/import?name=${encodeURIComponent(basename(file))}&as=reference`,
				file,
			),
		);
		const info = siblingInfoFacts(file, o.notice);
		const asset = imported.asset as { props?: { [k: string]: unknown } };
		const a = await client.requestOk("POST", `${base}/apply`, {
			commands: [
				{
					type: "asset.add",
					params: info
						? { ...asset, props: { ...asset.props, ...info } }
						: asset,
				},
			],
			actor: o.actor ?? "ai",
			label: o.label ?? "레퍼런스 넣기",
			...(o.group ? { group: o.group } : {}),
		});
		const id = (a.changed_ids as string[])[0] ?? "";
		return {
			value: {
				...a,
				reference_id: id,
				path: imported.path,
				...(info ? { source_facts: info } : {}),
			},
			human: `added reference ${id} (${String(imported.path)}, revision ${String(a.revision)}${info ? `, facts from ${infoFileOf(file)}` : ""}); analyse it with: reference analyze ${id}`,
		};
	}
	if (sub === "download") {
		if (!target)
			throw failure(
				"usage",
				"reference download needs a link (http or https)",
				{
					next: ["--help"],
				},
			);
		return {
			job: {
				type: "reference.download",
				params: { ...(o.params ?? {}), url: target },
			},
		};
	}
	if (sub === "sfx") {
		// `bundle_dir` in --params names a rea-video folder outside the project (local socket only); then no id is needed
		if (!target && o.params?.bundle_dir === undefined)
			throw failure("usage", "reference sfx needs a reference id", {
				next: ["reference", "list"],
			});
		return {
			job: {
				type: "reference.sfx",
				params: {
					...(o.params ?? {}),
					...(target ? { reference_id: target } : {}),
				},
			},
		};
	}
	if (sub === "previz") {
		if (!target && o.params?.bundle_dir === undefined)
			throw failure("usage", "reference previz needs a reference id", {
				next: ["reference", "list"],
			});
		const shots = o.shots
			? o.shots
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean)
			: o.params?.shots;
		if (!shots || (Array.isArray(shots) && shots.length === 0))
			throw failure(
				"usage",
				"reference previz needs --shots (the shots to draw: 5,21,8-10 or shot_005); the caller decides which shots get a previz",
				{ next: ["reference", "record", target ?? "<id>"] },
			);
		return {
			job: {
				type: "reference.previz",
				params: {
					...(o.params ?? {}),
					shots,
					...(target ? { reference_id: target } : {}),
				},
			},
		};
	}
	if (sub === "record") {
		const id = referenceId();
		const got = await client.requestOk(
			"GET",
			`${base}/references/${encodeURIComponent(id)}/analysis-record`,
		);
		const record = got.record as unknown as AnalysisRecord;
		return {
			value: { ok: true, record },
			human: recordSummary(id, record),
		};
	}
	if (sub === "bgm-record") {
		const id = referenceId();
		const got = await client.requestOk(
			"GET",
			`${base}/references/${encodeURIComponent(id)}/bgm`,
		);
		const record = got.record as unknown as BgmRecord;
		return {
			value: { ok: true, record },
			human: bgmSummary(id, record),
		};
	}
	if (sub === "compare") {
		if (!target)
			throw failure("usage", "reference compare needs a span note id", {
				next: ["notes", "--reference", "<id>"],
			});
		const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
		const c = spanCompare(
			doc,
			target,
			o.at === undefined ? undefined : secondsToUs(o.at, "--at"),
		);
		if (!c.ok)
			throw failure(c.code, c.message, {
				next: ["notes", "--reference", "<id>"],
			});
		const { ok: _ok, ...compare } = c;
		const range = (r: { start_us: number; end_us: number }) =>
			`${seconds(r.start_us)}-${seconds(r.end_us)}`;
		const notes = (list: readonly Note[]) =>
			list.map((n) => `    ${noteLine(n)}`);
		const t = compare.timeline;
		return {
			value: { ok: true, compare },
			human: [
				`가설: ${compare.note.text}`,
				`reference ${compare.reference.id} ${range(compare.reference)}`,
				...notes(compare.reference.notes),
				`timeline ${range(t)}${t.end_us > t.length_us ? ` (timeline ends at ${seconds(t.length_us)})` : ""}`,
				...t.lines.map(
					(l) => `    line ${l.id} ${range(l)} [${l.timing}] ${l.text}`,
				),
				...t.segments.map(
					(g) =>
						`    segment ${g.id} ${range({ start_us: g.at_us, end_us: g.at_us + g.duration_us })} ${g.track_id}/${g.asset_id}`,
				),
				...notes(t.notes),
			].join("\n"),
		};
	}
	throw failure(
		"usage",
		`reference takes list, add, download, survey, analyze, record, moments, tiles, sfx, previz, review-prepare, review-apply, separate, bgm, bgm-record, template-skill, remake or compare, not ${sub}`,
		{
			next: ["--help"],
		},
	);
}
