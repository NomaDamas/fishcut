// `capcut asset add`, `music add`, `sfx add` and `beats set` (goal capcut-render row 23, Part of #1309).
// A file of the user's becomes a CapCut entry plus a 조각 on a chosen or new track:
//   --video / --photo / --audio   a video, a picture, a sound file (CapCut's own import: `videos` entry of type video or
//                                 photo, `audios` entry of type extract_music with category `local`)
//   --extract <video file>        the sound of a video file as an audio 조각 (CapCut's 오디오 추출)
//   --record / --speech <file>    a recording or a speech file made elsewhere (types record and text_to_audio). CapCut keeps
//                                 these in the draft folder (`audio_record/`, `textReading/`), so they are always copied.
// `music add` and `sfx add` use the same path with the entry types `music` and `sound`; local files only, nothing is
// fetched from CapCut's library. Like `capcut insert` it is a core `segment.insert` with a seeded asset (add.ts), and
// the codec writer makes the CapCut entries (packages/core/capcut/new-entries.ts, #1370).
//
// Copy policy (explicit): CapCut stores an imported file by its absolute path and does not copy it, so that is the
// default. `--copy` puts the file into `Resources/fishcut-media/` of the written draft and stores that path instead.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	canonicalPath,
	DRAFT_COVER_FILE,
	draftReadStamp,
} from "@fishcut/core/capcut/draft-sync";
import { derivedId } from "@fishcut/core/capcut/ids";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import { locateMedia } from "@fishcut/core/capcut/media-check";
import {
	type AudioEntryType,
	entryPathOf,
	newEntryProps,
	PHOTO_DURATION_US,
	seedFields,
} from "@fishcut/core/capcut/new-entries";
import {
	draftPath,
	MEDIA_DIR,
	mediaCopyRel,
	mustCopyIn,
} from "@fishcut/core/capcut/readable-media";
import { FREEZE_PROVIDER } from "@fishcut/core/commands";
import { originParams, type VideoDocument } from "@fishcut/core/document";
import { FFMPEG, hasAlpha, shownSize } from "@fishcut/core/ffmpeg";
import type { Json } from "@fishcut/core/kernel";
import { sourceTime } from "@fishcut/core/planner";
import { sha256File } from "../capcut-draft.ts";
import { capcutFailure, capcutUsage as usage } from "../client.ts";
import { addCommands, fileLocator, seedOfNew } from "./add.ts";
import {
	applyEdit,
	draftFailure,
	type EditFlags,
	type EditResult,
	findSegment,
	openDraft,
	planWrite,
	unwrittenResult,
	userPath,
} from "./engine.ts";
import { writeDraftCover } from "./history.ts";
import { ffprobeJson, parseRange } from "./insert.ts";
import { parseFraction, parseOnOff, parseTime } from "./units.ts";

/** CapCut's folders inside a draft for what it records or reads aloud. */
const RECORD_DIR = "audio_record";
const SPEECH_DIR = "textReading";
/** What CapCut gives a picture on the timeline until the person drags it. */
export const DEFAULT_PHOTO_US = 5_000_000;

export type AssetCommand = "asset add" | "music add" | "sfx add";

export interface AssetArgs {
	readonly video?: string | undefined;
	readonly photo?: string | undefined;
	readonly audio?: string | undefined;
	readonly extract?: string | undefined;
	readonly record?: string | undefined;
	readonly speech?: string | undefined;
	readonly file?: string | undefined;
	readonly at?: string | undefined;
	readonly duration?: string | undefined;
	readonly range?: string | undefined;
	readonly track?: string | undefined;
	readonly copy?: boolean | undefined;
	readonly name?: string | undefined;
}

type Source =
	| { kind: "video"; file: string }
	| { kind: "photo"; file: string }
	| { kind: "audio"; file: string; audioType: AudioEntryType };

function sourceOf(
	command: AssetCommand,
	args: AssetArgs,
): Source & {
	flag: string;
} {
	if (command === "music add" || command === "sfx add") {
		if (args.file === undefined)
			return usage("--file <audio file> is required");
		const others = [
			args.video,
			args.photo,
			args.audio,
			args.extract,
			args.record,
			args.speech,
		].filter((x) => x !== undefined);
		if (others.length > 0)
			return usage(`${command} takes --file only (a local audio file)`);
		return {
			kind: "audio",
			file: args.file,
			audioType: command === "music add" ? "music" : "sound",
			flag: "--file",
		};
	}
	if (args.file !== undefined)
		return usage(
			"asset add takes --video, --photo, --audio, --extract, --record or --speech, not --file",
		);
	const given: [string, string | undefined, Source][] = [
		["--video", args.video, { kind: "video", file: "" }],
		["--photo", args.photo, { kind: "photo", file: "" }],
		[
			"--audio",
			args.audio,
			{ kind: "audio", file: "", audioType: "extract_music" },
		],
		[
			"--extract",
			args.extract,
			{ kind: "audio", file: "", audioType: "extract_music" },
		],
		["--record", args.record, { kind: "audio", file: "", audioType: "record" }],
		[
			"--speech",
			args.speech,
			{ kind: "audio", file: "", audioType: "text_to_audio" },
		],
	];
	const picked = given.filter(([, v]) => v !== undefined);
	if (picked.length !== 1)
		return usage(
			"give exactly one of --video, --photo, --audio, --extract, --record, --speech <file>",
		);
	const [flag, file, base] = picked[0] as [string, string, Source];
	return { ...base, file, flag };
}

interface Probed {
	readonly durationUs: number;
	readonly width?: number;
	readonly height?: number;
	readonly hasAudio: boolean;
	readonly hasAlpha?: boolean;
}

/** What the pinned ffprobe says about the file, checked against what the 조각 needs. */
function probe(file: string, kind: Source["kind"], flag: string): Probed {
	const j = ffprobeJson(file);
	const video = (j.streams ?? []).find((s) => s.codec_type === "video");
	const audio = (j.streams ?? []).find((s) => s.codec_type === "audio");
	const seconds = (s?: { duration?: string }) =>
		Number(s?.duration ?? j.containerSeconds ?? "");
	if (kind === "photo") {
		if (!video?.width || !video.height)
			throw capcutFailure("bad_request", `${file} has no picture (${flag})`);
		return {
			durationUs: PHOTO_DURATION_US,
			width: video.width,
			height: video.height,
			hasAudio: false,
			hasAlpha: hasAlpha(video),
		};
	}
	if (kind === "video") {
		const sec = seconds(video);
		// the shown size: a phone clip stored 3840x2160 with a quarter-turn display matrix is 2160x3840, as CapCut
		// records it for the same file (#1882)
		const size = video && shownSize(video);
		if (!size || !(sec > 0))
			throw capcutFailure(
				"bad_request",
				`${file} is not a video with a picture and a length (${flag})`,
			);
		return {
			durationUs: Math.round(sec * 1_000_000),
			width: size.width,
			height: size.height,
			hasAudio: audio !== undefined,
			hasAlpha: hasAlpha(video),
		};
	}
	if (!audio)
		throw capcutFailure("bad_request", `${file} has no sound (${flag})`);
	const sec = seconds(audio);
	if (!(sec > 0))
		throw capcutFailure("bad_request", `${file} has no length (${flag})`);
	return { durationUs: Math.round(sec * 1_000_000), hasAudio: true };
}

export function runAssetCommand(
	command: AssetCommand,
	draftInput: string,
	args: AssetArgs,
	flags: EditFlags,
): Promise<EditResult> {
	const cwd = flags.cwd ?? process.cwd();
	const src = sourceOf(command, args);
	if (args.at === undefined)
		return usage("--at <time> is required (a time with a unit, like 2s)");
	if (args.range !== undefined && args.duration !== undefined)
		return usage("give --range or --duration, not both");
	const atUs = parseTime(args.at, "--at");
	if (atUs < 0) return usage("--at must be 0 or later");

	const userFile = src.file.startsWith("/") ? src.file : join(cwd, src.file);
	if (!existsSync(userFile) || !statSync(userFile).isFile())
		throw capcutFailure("not_found", `${src.flag} ${userFile} is not a file`);
	const facts = probe(userFile, src.kind, src.flag);

	// range: the part of the file that plays; a picture plays from 0 for --duration (default 5s)
	let inUs = 0;
	let outUs = src.kind === "photo" ? DEFAULT_PHOTO_US : facts.durationUs;
	if (args.range !== undefined) [inUs, outUs] = parseRange(args.range);
	else if (args.duration !== undefined)
		outUs = parseTime(args.duration, "--duration");
	if (
		src.kind !== "photo" &&
		outUs > facts.durationUs &&
		outUs - facts.durationUs < 100_000
	)
		outUs = facts.durationUs; // frame rounding of the length
	if (!(inUs >= 0 && outUs > inUs && outUs <= facts.durationUs))
		throw capcutFailure(
			"bad_request",
			`capcut ${command}: the range ${inUs}-${outUs} us is not inside the file (0-${facts.durationUs} us)`,
		);

	// where the file is stored: where it is when CapCut reads it there, else a copy in the draft (readable-media.ts)
	const audioType = src.kind === "audio" ? src.audioType : undefined;
	const insideDraft = audioType === "record" || audioType === "text_to_audio";
	const name = args.name ?? basename(userFile);
	return applyEdit(
		draftInput,
		(doc, at) => {
			const copy =
				args.copy === true ||
				insideDraft ||
				mustCopyIn(userFile, at.target ?? at.root);
			const rel = copy
				? mediaCopyRel(
						basename(userFile),
						sha256File(userFile),
						audioType === "record"
							? RECORD_DIR
							: audioType === "text_to_audio"
								? SPEECH_DIR
								: MEDIA_DIR,
					)
				: undefined;
			const stored = rel === undefined ? userFile : draftPath(rel);
			const seed = seedOfNew(
				command,
				{
					kind: src.kind === "photo" ? "image" : src.kind,
					name,
					props:
						src.kind === "audio"
							? { duration_us: facts.durationUs }
							: {
									width: facts.width as number,
									height: facts.height as number,
									duration_us: facts.durationUs,
									has_audio: src.kind === "photo" ? false : facts.hasAudio,
								},
				},
				{
					path: stored,
					...(src.kind === "audio" ? { audioType: src.audioType } : {}),
				},
			);
			const add = addCommands(doc, {
				name: command.replace(" add", ""),
				seed,
				idSeed: `${command}|${userFile}|${atUs}|${inUs}|${outUs}`,
				hasAlpha: facts.hasAlpha,
				atUs,
				durationUs: outUs - inUs,
				// a picture has no source range in the core (it plays any part of itself)
				...(src.kind === "photo"
					? {}
					: {
							source: { in_us: inUs, out_us: outUs },
							sourceLimitUs: facts.durationUs,
						}),
				track: args.track,
				file: userFile,
			});
			const warnings = [...add.warnings];
			if (!copy)
				warnings.push(
					`the draft names the file by its path (${stored}), as CapCut does for an import; CapCut reads it there`,
				);
			return {
				name: `capcut ${command}`,
				commands: add.commands,
				warnings,
				...(rel === undefined ? {} : { files: [{ rel, source: userFile }] }),
			};
		},
		flags,
	);
}

export interface BeatsArgs {
	readonly segment?: readonly string[] | undefined;
	readonly ai?: string | undefined;
}

/** `beats set`: CapCut's automatic beat marks on or off for an audio 조각 (core `ai_beats`). Draws nothing. */
export function runBeatsSet(
	draftInput: string,
	args: BeatsArgs,
	flags: EditFlags,
): Promise<EditResult> {
	if ((args.segment ?? []).length !== 1)
		return usage("give exactly one --segment <id>");
	if (args.ai === undefined) return usage("--ai on|off is required");
	const enableAi = parseOnOff(args.ai, "--ai");
	return applyEdit(
		draftInput,
		(doc) => {
			const seg = findSegment(doc, (args.segment as string[])[0] as string);
			if (seg.segment.kind !== "audio")
				return usage(
					`the 조각 ${seg.segment.id} is ${seg.segment.kind}, not audio (beats belong to an audio 조각)`,
				);
			return {
				name: "capcut beats set",
				commands: [
					{
						type: "segment.set_audio",
						params: {
							segment_id: seg.segment.id,
							props: { ai_beats: enableAi ? true : null },
						},
					},
				],
			};
		},
		flags,
	);
}

/**
 * The frame a video 조각 gives at a timeline time (`--at`, default its start): the 조각, the time, the video entry and
 * its file where it is. `purpose` says what the frame is for, in the refusal of a 조각 that is not a video.
 */
function videoFrame(
	doc: VideoDocument,
	root: string,
	ref: string,
	at: string | undefined,
	purpose: string,
) {
	const seg = findSegment(doc, ref).segment;
	if (seg.kind !== "video")
		return usage(`the 조각 ${seg.id} is ${seg.kind}: ${purpose}`);
	const atUs = at === undefined ? seg.at_us : parseTime(at, "--at");
	if (!(atUs >= seg.at_us && atUs < seg.at_us + seg.duration_us))
		return usage(
			`--at ${atUs} us is outside the 조각 (${seg.at_us}-${seg.at_us + seg.duration_us} us)`,
		);
	const asset = doc.assets.find((a) => a.id === seg.asset_id);
	// an imported entry has its path; one made earlier in this history has it in its seed
	const path = asset ? entryPathOf(asset) : undefined;
	if (!asset || path === undefined)
		return usage(`the 조각 ${seg.id} has no video file entry`);
	const located = locateMedia(path, root);
	if (located.status !== "ok")
		throw capcutFailure(
			"not_found",
			`the video file of the 조각 is ${located.status === "missing" ? "missing" : `refused (${located.why})`}`,
		);
	return { seg, atUs, asset, path, real: located.real };
}

/** One picture out of `source` with the pinned ffmpeg, into `out`; `before` and `after` are the options around the input. */
function cutPicture(
	before: readonly string[],
	source: string,
	after: readonly string[],
	out: string,
	what: string,
): void {
	const r = spawnSync(
		FFMPEG,
		[
			"-y",
			"-v",
			"error",
			...before,
			"-i",
			`file:${source}`,
			"-frames:v",
			"1",
			...after,
			out,
		],
		{ encoding: "utf8", timeout: 120_000 },
	);
	if (r.status !== 0 || !existsSync(out))
		throw capcutFailure(
			"bad_request",
			`ffmpeg cannot ${what} (${(r.stderr || "").trim().split("\n").slice(-1)[0] ?? ""})`,
		);
}

export interface FreezeArgs {
	readonly segment?: readonly string[] | undefined;
	readonly at?: string | undefined;
	readonly duration?: string | undefined;
}

/**
 * `segment freeze`: one frame of a video 조각 as a still, the way CapCut's 정지 프레임 does it: the core's
 * `segment.freeze` cuts the 조각 at `--at`, puts the still in the gap on the same track for `--duration` and moves what
 * follows on that track later. The frame is cut from the source file with the pinned ffmpeg into the draft folder,
 * and the still's `photo` entry carries CapCut's `freeze` object (the seed; new-entries.ts writes the nine entries
 * CapCut writes for a freeze).
 */
export async function runFreezeCommand(
	draftInput: string,
	args: FreezeArgs,
	flags: EditFlags,
): Promise<EditResult> {
	if ((args.segment ?? []).length !== 1)
		return usage("give exactly one --segment <id>");
	if (args.duration === undefined)
		return usage("--duration <time> is required (how long the still shows)");
	const durationUs = parseTime(args.duration, "--duration");
	if (durationUs <= 0) return usage("--duration must be more than 0");
	const work = mkdtempSync(join(tmpdir(), "fishcut-capcut-freeze-"));
	try {
		return await applyEdit(
			draftInput,
			(doc, at) => {
				const { seg, atUs, asset, path, real } = videoFrame(
					doc,
					at.root,
					(args.segment as string[])[0] as string,
					args.at,
					"only a video 조각 has frames to freeze",
				);
				const timestampUs = sourceTime(seg, atUs - seg.at_us);
				const key = createHash("md5")
					.update(`${path}|${timestampUs}`)
					.digest("hex");
				const rel = `${key}_${timestampUs}-sdr709.png`;
				const frame = join(work, rel);
				cutPicture(
					["-ss", (timestampUs / 1_000_000).toFixed(6)],
					real,
					[],
					frame,
					`cut a frame at ${timestampUs} us`,
				);
				const size = ffprobeJson(frame).streams?.find(
					(x) => x.width && x.height,
				);
				if (!size?.width || !size.height)
					throw capcutFailure("internal", "the cut frame has no size");
				// the codec's seed of a picture, made CapCut's 정지 프레임 (`seedFor`, the daemon's freeze job uses it too)
				const seed = seedOfNew(
					"segment freeze",
					{
						kind: "image",
						name: "Freeze",
						props: { width: size.width, height: size.height },
					},
					{
						path: draftPath(rel),
						name: "Freeze",
						freeze: {
							source_entry_id: asset.id,
							source_path: path,
							timestamp_us: timestampUs,
						},
					},
				);
				const idSeed = `freeze|${seg.id}|${timestampUs}|${atUs}|${durationUs}`;
				const props = newEntryProps(seed, doc.canvas);
				// a picture out of a fetched file still shows its author's work (#2734); any other still is written as before
				const origin = originParams(asset);
				const provenance = {
					provider: FREEZE_PROVIDER,
					recipe_hash: sha256File(frame),
					params: { asset_id: asset.id, source_us: timestampUs, ...origin },
				};
				return {
					name: "capcut segment freeze",
					commands: [
						{
							type: "segment.freeze",
							params: {
								segment_id: seg.id,
								at_us: atUs,
								duration_us: durationUs,
								asset: {
									id: derivedId("freeze-asset", at.draftId, idSeed),
									kind: "image",
									name: "Freeze",
									source: fileLocator(frame) as unknown as Json,
									props: props.asset,
									capcut: seedFields(seed),
									...(Object.keys(origin).length > 0 ? { provenance } : {}),
								},
								id: derivedId("freeze-segment", at.draftId, idSeed),
								new_id: derivedId("freeze-split", at.draftId, idSeed),
							},
						},
					],
					files: [{ rel, source: frame }],
				};
			},
			flags,
		);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

export interface FilterTrackArgs {
	readonly resource?: string | undefined;
	readonly at?: string | undefined;
	readonly duration?: string | undefined;
	readonly intensity?: string | undefined;
	readonly name?: string | undefined;
}

/** The folder of a filter in this Mac's CapCut effect cache: `<root>/Cache/effect/<id>/<bundle>`. */
function cachedFilterFolder(id: string): string | undefined {
	if (!/^[0-9A-Za-z_-]+$/.test(id)) return undefined;
	for (const root of defaultCacheRoots()) {
		const dir = join(root, "Cache/effect", id);
		if (!existsSync(dir)) continue;
		const bundle = readdirSync(dir, { withFileTypes: true })
			.filter((e) => e.isDirectory())
			.map((e) => e.name)
			.sort()[0];
		if (bundle) return join(dir, bundle);
	}
	return undefined;
}

/**
 * `filter-track add`: an adjustment layer. CapCut's filter track holds a filter over everything under it for as long as
 * the 조각 lasts (core kind `adjustment` on a new track). The filter has to be in this Mac's CapCut effect cache
 * already (nothing is fetched, nothing copied): the draft names it by its cache folder, as CapCut does.
 */
export function runFilterTrackAdd(
	draftInput: string,
	args: FilterTrackArgs,
	flags: EditFlags,
): Promise<EditResult> {
	if (args.resource === undefined)
		return usage("--resource <filter id> is required");
	if (args.at === undefined) return usage("--at <time> is required");
	if (args.duration === undefined)
		return usage("--duration <time> is required");
	const atUs = parseTime(args.at, "--at");
	const durationUs = parseTime(args.duration, "--duration");
	if (atUs < 0) return usage("--at must be 0 or later");
	if (!(durationUs > 0)) return usage("--duration must be more than 0");
	const intensity =
		args.intensity === undefined
			? 1
			: parseFraction(args.intensity, "--intensity");
	const resource = args.resource;
	const folder = cachedFilterFolder(resource);
	if (!folder)
		throw capcutFailure(
			"not_found",
			`filter ${resource} is not in this Mac's CapCut effect cache (Cache/effect/${resource}); use a filter in CapCut once so it is cached, nothing is downloaded here`,
		);
	if (!folder.includes("/User Data/"))
		throw capcutFailure(
			"bad_request",
			`the cache folder ${folder} is not under a CapCut "User Data" folder`,
		);
	return applyEdit(
		draftInput,
		(doc) => {
			const add = addCommands(doc, {
				name: "filter-track",
				seed: {
					entry: "filter",
					resource_id: resource,
					name: args.name ?? resource,
					path: folder,
					intensity,
				},
				idSeed: `${resource}|${atUs}|${durationUs}`,
				atUs,
				durationUs,
			});
			return {
				name: "capcut filter-track add",
				commands: add.commands,
				warnings: add.warnings,
			};
		},
		flags,
	);
}

export interface CoverArgs {
	readonly image?: string | undefined;
	readonly segment?: readonly string[] | undefined;
	readonly at?: string | undefined;
}

/**
 * `cover set`: the draft's cover picture. CapCut keeps it as `draft_cover.jpg` in the draft folder (the name
 * `draft_meta_info.json` gives as `draft_cover`) and shows it in its project list. The picture comes from a file, or is
 * a frame of a video 조각 cut with the pinned ffmpeg. The draft's timeline does not change and the video does not
 * show the cover, so nothing is drawn.
 */
export async function runCoverSet(
	draftInput: string,
	args: CoverArgs,
	flags: EditFlags,
): Promise<EditResult> {
	const cwd = flags.cwd ?? process.cwd();
	const haveSegment = (args.segment ?? []).length > 0;
	if ((args.image === undefined) === !haveSegment)
		return usage("give --image <file> or --segment <id>, not both");
	if (args.image !== undefined && args.at !== undefined)
		return usage("--at goes with --segment");
	const { root, draft, doc } = openDraft(draftInput, cwd);
	let input: string;
	let seek: string[] = [];
	let what: string;
	if (args.image !== undefined) {
		input = args.image.startsWith("/") ? args.image : join(cwd, args.image);
		if (!existsSync(input) || !statSync(input).isFile())
			throw capcutFailure("not_found", `--image ${input} is not a file`);
		what = `picture ${basename(input)}`;
	} else {
		if ((args.segment ?? []).length !== 1)
			return usage("give exactly one --segment <id>");
		const { seg, atUs, real } = videoFrame(
			doc,
			root,
			(args.segment as string[])[0] as string,
			args.at,
			"a cover frame comes from a video 조각",
		);
		input = real;
		seek = ["-ss", (sourceTime(seg, atUs - seg.at_us) / 1_000_000).toFixed(6)];
		what = `frame at ${atUs} us of the 조각 ${seg.id}`;
	}
	const work = mkdtempSync(join(tmpdir(), "fishcut-capcut-cover-"));
	try {
		const jpg = join(work, DRAFT_COVER_FILE);
		cutPicture(
			seek,
			input,
			["-vf", "scale='min(1280,iw)':-2", "-q:v", "3"],
			jpg,
			`make a cover from ${input}`,
		);
		const plan = planWrite(root, flags);
		const base = {
			ok: true as const,
			command: "capcut cover set",
			draft: root,
			dry_run: flags.dryRun,
			warnings: [],
		};
		const changes = [
			{
				node: "name",
				id: DRAFT_COVER_FILE,
				change: draft.files.some((f) => f.path === DRAFT_COVER_FILE)
					? "update"
					: "add",
				after: what,
			} as const,
		];
		if (plan.target === null || flags.dryRun) {
			// an in-place write goes to the draft where it really is (#1565): the daemon takes the same canonical path, so
			// a dry run names the folder the write would write, also when the draft is given through a symbolic link
			const real = plan.mode === "in-place" ? canonicalPath(root) : root;
			return unwrittenResult({
				root: real,
				draft: { ...draft, root: real },
				mode: plan.mode,
				flags,
				base,
				changes,
				files: [DRAFT_COVER_FILE],
			});
		}
		// the daemon writes it (#1516): under the draft's edit lock it checks that the draft is still the one read here,
		// refuses a draft CapCut has open, makes the backup, writes and reads back; the picture stays until it answers
		let written: { target: string; backup: string | null };
		try {
			written = await writeDraftCover(
				{
					draft: root,
					cover: jpg,
					read_stamp: draftReadStamp(draft),
					...(plan.mode === "new" ? { target: plan.target } : {}),
					...(plan.mode === "in-place" && flags.backupDir !== undefined
						? { backup_dir: userPath(flags.backupDir, cwd) }
						: {}),
				},
				flags.history ?? {},
			);
		} catch (e) {
			throw draftFailure(e);
		}
		return {
			...base,
			changed: true,
			mode: plan.mode,
			target: written.target,
			backup: written.backup,
			changes,
			files: [DRAFT_COVER_FILE],
			verified: true,
		};
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
