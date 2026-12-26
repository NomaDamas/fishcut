// `reference remake <reference id> --draft-out <folder>` (goal reference-remake row 6, #1441): one command from a
// reference to a 재현 초안 (glossary). It reads (or makes, through the daemon's free local jobs) the reference's 분석 기록,
// 원곡 record and 효과음 맞춤 report, plans the remake (@fishcut/core/remake), makes a new Fishcut project from CapCut's
// empty draft shape (`capcut import` of the synthetic empty draft, a fresh document id), brings the media in through the
// daemon's import, sends the whole assembly as ONE `apply` (one undo entry, `레퍼런스 재현 초안`), and writes the CapCut
// draft with `capcut write`. The summary (`fishcut.remake-summary`) is printed and written next to the draft folder
// and into the project. Contract: scripts/remake-proof/README.md "재현 명령 계약".
import { randomUUID } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import {
	basename,
	dirname,
	extname,
	isAbsolute,
	join,
	resolve,
} from "node:path";
import { writableAnimations } from "@fishcut/core/capcut/animation-rows";
import { capcutFonts } from "@fishcut/core/capcut/font-files";
import {
	draftPath,
	MEDIA_DIR,
	mustCopyIn,
} from "@fishcut/core/capcut/readable-media";
import type { Locator, VideoDocument } from "@fishcut/core/document";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { defined, truthy } from "@fishcut/core/kernel";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	type AnalysisRecord,
	type BgmRecord,
	type SfxMatchReport,
	scanPrevizShots,
} from "@fishcut/core/providers";
import {
	type MethodFile,
	needsEvidence,
	type PlannedBgm,
	type PlannedSfx,
	planRemake,
	REMAKE_METHODS_SCHEMA,
	REMAKE_SUMMARY_SCHEMA,
	type RemakePlan,
	type ShotEvidence,
	shotEvidence,
} from "@fishcut/core/remake";
import { importDraft, SOURCE_DIR, writeDraft } from "./capcut-draft.ts";
import { effectBundleIn } from "./capcut-resources.ts";
import { type DaemonClient, expectOk, failure, jobStatus } from "./client.ts";
import {
	buildRemakeBatch,
	type CutMedia,
	type RemakeMedia,
} from "./remake-batch.ts";
import { CUT_CLIP_PRODUCERS } from "./remake-clips.ts";
import "./remake-producers.ts";

/** CapCut's empty draft shape the new project starts from (synthetic, no user data). */
export const REMAKE_DONOR = "packages/core/capcut/fixtures/synthetic-empty";
export const REMAKE_SUMMARY_FILE = "remake-summary.json";
export const REMAKE_LABEL = "레퍼런스 재현 초안";
/** The remake's canvas: 9:16 at CapCut's usual frame rate. */
export const REMAKE_CANVAS = {
	width: 1080,
	height: 1920,
	fps: { num: 30, den: 1 },
} as const;
/** Placeholder card colours, one per method, so a person sees which cuts still wait for their clip. */
const CARD_COLOUR = { previz: "0x2b3a55", harness: "0x2f4a3a" } as const;

export interface RemakeOptions {
	readonly draftOut?: string;
	readonly bundle?: string;
	/** A pinned original song (absolute path) and its sha256: the original is not searched for (#1469). */
	readonly audioFile?: string;
	readonly audioSha256?: string;
	readonly audioSourceUrl?: string;
	readonly methods?: string;
	readonly projectOut?: string;
	readonly name?: string;
	/** Messages for a person (progress); nothing when --json. */
	readonly log: (line: string) => void;
}

type Obj = { [k: string]: unknown };

async function runJob(
	client: DaemonClient,
	base: string,
	type: string,
	params: Obj,
): Promise<{ ok: true; result: Obj } | { ok: false; why: string }> {
	const a = await client.request("POST", `${base}/jobs`, { type, params });
	if (!a.ok) return { ok: false, why: `${a.error.code}: ${a.error.message}` };
	const id = (a.job as { id: string }).id;
	const done = await jobStatus(client, id, true);
	const job = done.job as {
		status: string;
		result?: Obj;
		error?: { message?: string } | string;
	};
	if (job.status !== "done")
		return {
			ok: false,
			why: `job ${type} ${job.status}: ${typeof job.error === "string" ? job.error : (job.error?.message ?? "")}`.slice(
				0,
				400,
			),
		};
	return { ok: true, result: job.result ?? {} };
}

/** The newest `sfx-match.json` the 효과음 맞춤 job left for this reference in the project. */
function latestSfxReport(projectDir: string, id: string): string | undefined {
	const dir = join(projectDir, "analysis", "sfx-match");
	if (!existsSync(dir)) return undefined;
	const runs = readdirSync(dir)
		.filter((n) => n.startsWith(`${id}-`))
		.map((n) => join(dir, n, "sfx-match.json"))
		.filter((f) => existsSync(f))
		.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
	return runs[0];
}

function readMethods(file: string | undefined): MethodFile | undefined {
	if (!file) return undefined;
	let v: unknown;
	try {
		v = JSON.parse(readFileSync(file, "utf8"));
	} catch (e) {
		throw failure("bad_json", `--methods ${file}: ${(e as Error).message}`);
	}
	const o = v as Partial<MethodFile>;
	if (
		typeof o !== "object" ||
		o === null ||
		typeof o.cuts !== "object" ||
		o.cuts === null ||
		Object.values(o.cuts).some(
			(c) =>
				typeof c !== "object" ||
				c === null ||
				(c.method !== "previz" && c.method !== "harness"),
		)
	)
		throw failure(
			"bad_request",
			`--methods ${file} must be {"schema":"${REMAKE_METHODS_SCHEMA}","cuts":{"<shot id or index>":{"method":"previz"|"harness","reason":"..."}}}`,
		);
	return o as MethodFile;
}

function probeSeconds(file: string): number {
	const r = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-show_entries",
		"format=duration",
		"-of",
		"default=nw=1:nk=1",
		file,
	]);
	const s = Number(r.stdout.toString().trim());
	if (r.exitCode !== 0 || !(s > 0))
		throw failure("bad_request", `cannot read the length of ${file}`);
	return s;
}

/** A solid card per method (the 컷 placeholder until rows 7/8 give the clip), made with the pinned ffmpeg. */
function card(dir: string, method: "previz" | "harness"): string {
	const file = join(dir, `remake-card-${method}.png`);
	if (existsSync(file)) return file;
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`color=c=${CARD_COLOUR[method]}:s=${REMAKE_CANVAS.width}x${REMAKE_CANVAS.height}`,
		"-frames:v",
		"1",
		file,
	]);
	if (r.exitCode !== 0)
		throw failure(
			"bad_request",
			`ffmpeg could not make the placeholder card: ${r.stderr.toString().slice(0, 200)}`,
		);
	return file;
}

export interface RemakeResult {
	readonly ok: true;
	readonly draft: string;
	readonly project: string;
	readonly summary: Obj;
}

export async function runRemake(
	referenceId: string | undefined,
	o: RemakeOptions,
	client: DaemonClient,
	base: string,
	sourceProjectDir: string,
): Promise<RemakeResult> {
	if (!referenceId)
		throw failure("usage", "reference remake needs a reference id", {
			next: ["reference", "list"],
		});
	if (!o.draftOut)
		throw failure(
			"usage",
			"reference remake needs --draft-out <folder> (a new CapCut draft folder, fishcut-yymmdd-<topic> in CapCut)",
			{ next: ["--help"] },
		);
	const draftOut = resolve(o.draftOut);
	if (existsSync(draftOut))
		throw failure("conflict", `--draft-out ${draftOut} already exists`, {
			next: [
				"reference",
				"remake",
				referenceId,
				"--draft-out",
				`${draftOut}-2`,
			],
		});

	const projectFolder = async (params: { path: string } | { name: string }) => {
		const answer = await client.requestOk(
			"POST",
			"/api/projects/new-folder",
			params,
		);
		return answer.path as string;
	};
	// An explicit destination is checked by the connected daemon before even the source analysis can write files.
	const requestedFolder = o.projectOut
		? await projectFolder({ path: resolve(o.projectOut) })
		: undefined;

	// 1. the reference and its 분석 묶음
	const sourceDoc = (await client.requestOk("GET", base)).doc as VideoDocument;
	const ref = sourceDoc.assets.find(
		(a) => a.id === referenceId && a.kind === "reference",
	);
	if (!ref)
		throw failure("not_found", `reference "${referenceId}" does not exist`, {
			next: ["reference", "list"],
		});
	const refFile = ref.source
		? resolve(sourceProjectDir, ref.source.path)
		: undefined;
	const bundleDir = join(
		sourceProjectDir,
		"analysis",
		"references",
		referenceId,
		"rea-video",
	);
	if (o.bundle) {
		const given = resolve(o.bundle);
		if (!existsSync(join(given, "breakdown.json")))
			throw failure(
				"not_found",
				`--bundle ${given} is not a rea-video 분석 묶음 (no breakdown.json)`,
			);
		if (existsSync(join(bundleDir, "breakdown.json")))
			o.log(
				`the reference already has a 분석 묶음 (${bundleDir}); --bundle is not copied over it`,
			);
		else {
			mkdirSync(dirname(bundleDir), { recursive: true });
			cpSync(given, bundleDir, { recursive: true });
			o.log(`분석 묶음 copied from ${given}`);
		}
	}
	let recordAnswer = await client.request(
		"GET",
		`${base}/references/${encodeURIComponent(referenceId)}/analysis-record`,
	);
	if (!recordAnswer.ok && recordAnswer.error.code === "not_analyzed") {
		o.log(`analysing ${referenceId} with rea-video (local, free) ...`);
		const j = await runJob(client, base, "reference.analyze", {
			reference_id: referenceId,
			model: "rea-video-analysis",
		});
		if (!j.ok)
			throw failure("bad_request", `reference analyze failed: ${j.why}`, {
				next: ["reference", "analyze", referenceId],
			});
		recordAnswer = await client.request(
			"GET",
			`${base}/references/${encodeURIComponent(referenceId)}/analysis-record`,
		);
	}
	const record = expectOk(recordAnswer).record as unknown as AnalysisRecord;

	// 2. 원곡 and 효과음 맞춤 (free local jobs when missing)
	let bgm: BgmRecord | null = null;
	let bgmMissing: string | undefined;
	const bgmPath = `${base}/references/${encodeURIComponent(referenceId)}/bgm`;
	let bgmAnswer = await client.request("GET", bgmPath);
	if (!bgmAnswer.ok && bgmAnswer.error.code === "no_bgm_record") {
		o.log(`finding the original song of ${referenceId} ...`);
		const j = await runJob(client, base, "reference.bgm", {
			reference_id: referenceId,
			...(o.audioFile
				? {
						audio_file: o.audioFile,
						audio_sha256: o.audioSha256,
						...(o.audioSourceUrl ? { audio_source_url: o.audioSourceUrl } : {}),
					}
				: {}),
		});
		if (j.ok) bgmAnswer = await client.request("GET", bgmPath);
		else bgmMissing = j.why;
	}
	if (bgmAnswer.ok) {
		const r = bgmAnswer.record as unknown as BgmRecord;
		// the record names its audio inside the source project
		bgm =
			r.audio?.path && !isAbsolute(r.audio.path)
				? {
						...r,
						audio: { ...r.audio, path: join(sourceProjectDir, r.audio.path) },
					}
				: r;
	} else bgmMissing ??= `${bgmAnswer.error.code}: ${bgmAnswer.error.message}`;

	let sfx: SfxMatchReport | null = null;
	let sfxMissing: string | undefined;
	let sfxFile = latestSfxReport(sourceProjectDir, referenceId);
	if (!sfxFile && record.sfx.length > 0) {
		o.log(`matching ${record.sfx.length} 효과음 events ...`);
		const j = await runJob(client, base, "reference.sfx", {
			reference_id: referenceId,
		});
		if (j.ok && typeof j.result.file === "string")
			sfxFile = join(sourceProjectDir, j.result.file);
		else if (!j.ok) sfxMissing = j.why;
	}
	if (sfxFile)
		sfx = JSON.parse(readFileSync(sfxFile, "utf8")) as SfxMatchReport;

	// 3. the plan
	const methods = readMethods(o.methods ? resolve(o.methods) : undefined);
	// the cuts whose label rea-video itself doubts (transcode erased the noise) are read by the free local detector
	const evidence = new Map<string, ShotEvidence>();
	const doubted = record.shots.filter((s) => needsEvidence(s, methods));
	if (doubted.length > 0) {
		o.log(
			`reading ${doubted.length} cuts the transcode left in doubt with the object detector ...`,
		);
		const scanned = await scanPrevizShots(
			bundleDir,
			doubted.map((s) => s.id),
		);
		if (scanned.unavailable)
			o.log(`no live-action evidence (${scanned.unavailable})`);
		const aspect =
			record.source.width && record.source.height
				? record.source.width / record.source.height
				: 9 / 16;
		for (const [id, scan] of scanned.scans)
			if (scan) evidence.set(id, shotEvidence(scan, aspect));
	}
	const fonts = capcutFonts();
	const plan = planRemake({
		record,
		evidence,
		bgm,
		...(bgmMissing ? { bgm_missing: bgmMissing } : {}),
		sfx,
		...(sfxMissing ? { sfx_missing: sfxMissing } : {}),
		...(methods ? { methods } : {}),
		canvas: REMAKE_CANVAS,
		writable: writableAnimations(effectBundleIn()),
	});

	// 4. the new project: CapCut's empty draft shape, a fresh document id, opened by the daemon
	const name = o.name ?? `remake-${basename(draftOut)}`;
	const projectDir =
		requestedFolder === undefined
			? await projectFolder({ name })
			: await projectFolder({ path: requestedFolder });
	// a fresh document id: every remake starts from the same empty draft, and the daemon opens one project per id
	importDraft(join(PROGRAM_ROOT, REMAKE_DONOR), projectDir, false, {
		freshId: true,
		name,
	});
	const opened = await client.requestOk("POST", "/api/projects/open", {
		path: projectDir,
	});
	const pbase = `/api/projects/${encodeURIComponent((opened.project as { id: string }).id)}`;

	// 5. media: into the project through the daemon's import, and into the draft's own folder (CapCut reads only ~/Movies)
	const draftMedia = join(projectDir, SOURCE_DIR, MEDIA_DIR);
	mkdirSync(draftMedia, { recursive: true });
	const used = new Set<string>();
	const bring = async (
		file: string,
		wanted: string,
	): Promise<RemakeMedia & { width?: number; height?: number }> => {
		const ext = extname(file).toLowerCase();
		let stem = basename(wanted, extname(wanted)).replace(
			/[^A-Za-z0-9._-]/g,
			"_",
		);
		let n = 2;
		while (used.has(`${stem}${ext}`)) stem = `${stem}-${n++}`;
		const fileName = `${stem}${ext}`;
		used.add(fileName);
		// a file CapCut reads where it is (its own cache under ~/Movies) is named by its path, not copied: CapCut's
		// assets are referenced, never redistributed; anything else is copied into the draft's own folder
		const copy = mustCopyIn(file, draftOut);
		if (copy) copyFileSync(file, join(draftMedia, fileName));
		const imported = expectOk(
			await client.upload(
				`${pbase}/import?name=${encodeURIComponent(fileName)}`,
				file,
			),
		);
		const asset = imported.asset as {
			source: Locator;
			props?: {
				duration_us?: number;
				width?: number;
				height?: number;
				has_audio?: boolean;
			};
		};
		const projectFile = join(projectDir, asset.source.path);
		const still = [".png", ".jpg", ".jpeg", ".webp"].includes(ext);
		const duration =
			asset.props?.duration_us ??
			(still ? 0 : Math.round(probeSeconds(file) * 1e6));
		return {
			draftPath: copy ? draftPath(`${MEDIA_DIR}/${fileName}`) : file,
			locator: asset.source,
			file: projectFile,
			name: fileName,
			duration_us: duration,
			...truthy({ width: asset.props?.width, height: asset.props?.height }),
			...defined({ has_audio: asset.props?.has_audio }),
		};
	};

	const workDir = join(projectDir, "remake");
	mkdirSync(workDir, { recursive: true });
	const runToken = randomUUID();
	const cutMedia = new Map<number, CutMedia>();
	const cards = new Map<string, RemakeMedia>();
	for (const cut of plan.cuts) {
		const producer = CUT_CLIP_PRODUCERS[cut.method];
		const shot = record.shots.find((s) => s.id === cut.shot_id);
		const clip =
			producer && shot && refFile
				? await producer({
						cut,
						shot,
						captions: record.captions.filter(
							(c) => c.start_us < cut.end_us && c.end_us > cut.start_us,
						),
						reference: {
							file: refFile,
							width: record.source.width,
							height: record.source.height,
							fps: record.source.fps,
						},
						canvas: REMAKE_CANVAS,
						workDir: join(workDir, `cut-${String(cut.index).padStart(3, "0")}`),
						referenceId,
						siblings: plan.cuts
							.filter((c) => c.method === cut.method)
							.map((c) => c.shot_id),
						runToken,
						log: o.log,
						sourceProjectDir,
						runJob: (type, params) => runJob(client, base, type, params),
					})
				: null;
		if (clip) {
			const m = await bring(
				clip.file,
				`cut-${String(cut.index).padStart(3, "0")}-${cut.method}${extname(clip.file)}`,
			);
			cutMedia.set(cut.index, {
				...m,
				kind: clip.kind,
				filled: true,
				producer: clip.producer,
				...(clip.facts ? { facts: clip.facts } : {}),
			});
			continue;
		}
		// the placeholder card: one file per method that every waiting cut shares
		let c = cards.get(cut.method);
		if (!c) {
			c = await bring(
				card(workDir, cut.method),
				`remake-card-${cut.method}.png`,
			);
			cards.set(cut.method, c);
		}
		cutMedia.set(cut.index, {
			...c,
			name: `placeholder-${cut.method}-${cut.shot_id}.png`,
			kind: "image",
			filled: false,
			producer: null,
		});
	}
	const bgmMedia = new Map<PlannedBgm, RemakeMedia>();
	for (const b of plan.bgm)
		bgmMedia.set(b, await bring(b.file, `bgm${extname(b.file)}`));
	const sfxMedia = new Map<PlannedSfx, RemakeMedia>();
	for (const s of plan.sfx) {
		const m = await bring(s.file, s.name);
		sfxMedia.set(s, { ...m, name: s.name });
	}

	// 6. one batch, one undo entry
	const doc = (await client.requestOk("GET", pbase)).doc as VideoDocument;
	const batch = buildRemakeBatch({
		doc,
		plan,
		canvas: REMAKE_CANVAS,
		cuts: cutMedia,
		bgm: bgmMedia,
		sfx: sfxMedia,
		fonts: fonts.lookup,
		reference: referenceId,
	});
	const applied = await client.requestOk("POST", `${pbase}/apply`, {
		commands: batch.commands,
		actor: "ai",
		label: REMAKE_LABEL,
	});
	fonts.copyInto(projectDir);

	// 7. the CapCut draft
	const written = writeDraft(projectDir, draftOut, basename(draftOut));

	const summary = remakeSummary({
		referenceId,
		sourceProjectDir,
		projectDir,
		draft: written.draft,
		plan,
		bgm: bgm,
		batch,
		cutMedia,
		revision: Number(applied.revision),
		commands: batch.commands.length,
	});
	writeFileSync(
		join(dirname(draftOut), REMAKE_SUMMARY_FILE),
		`${JSON.stringify(summary, null, 2)}\n`,
	);
	writeFileSync(
		join(workDir, REMAKE_SUMMARY_FILE),
		`${JSON.stringify(summary, null, 2)}\n`,
	);
	return { ok: true, draft: written.draft, project: projectDir, summary };
}

function remakeSummary(a: {
	referenceId: string;
	sourceProjectDir: string;
	projectDir: string;
	draft: string;
	plan: RemakePlan;
	bgm: BgmRecord | null;
	batch: ReturnType<typeof buildRemakeBatch>;
	cutMedia: Map<number, CutMedia>;
	revision: number;
	commands: number;
}): Obj {
	const { plan, batch } = a;
	const cuts = plan.cuts.map((c) => {
		const m = a.cutMedia.get(c.index);
		return {
			index: c.index,
			shot_id: c.shot_id,
			start_us: c.start_us,
			end_us: c.end_us,
			kind: c.kind,
			method: c.method,
			reason: c.reason,
			decided_by: c.decided_by,
			evidence: c.evidence,
			filled: m?.filled ?? false,
			producer: m?.producer ?? null,
			// the clip in the remake project (absolute) and what its producer measured, for the clip checks (AC-4)
			clip: m?.filled ? m.file : null,
			facts: m?.facts ?? null,
			segment: batch.cutSegments.get(c.index) ?? null,
		};
	});
	const byMethod: { [k: string]: number } = {};
	for (const c of cuts) byMethod[c.method] = (byMethod[c.method] ?? 0) + 1;
	const sfx = plan.sfx
		.filter((s) => batch.sfxSegments.has(s))
		.map((s) => ({
			file: s.name,
			at_us: s.at_us,
			duration_us: batch.sfxSegments.get(s)?.duration_us ?? null,
			type: s.type,
			evidence: s.evidence,
			event: s.event,
			source: s.source,
			license: s.license,
			score: s.score,
			audio_sim: s.audio_sim,
			good_enough: s.good_enough,
			sound_file: s.file,
			segment: batch.sfxSegments.get(s)?.id ?? null,
		}));
	const bgm = plan.bgm.map((b) => ({
		file: b.file,
		at_us: b.at_us,
		source: b.source_url ?? "original song (reference bgm)",
		license: null,
		score: b.confidence,
		status: b.status,
		song_status: b.song_status,
		sha256: b.sha256,
		title: b.title,
		artist: b.artist,
		source_in_us: b.source.in_us,
		source_out_us: b.source.out_us,
		speed: b.speed,
		volume: b.volume,
		fade_in_us: b.fade_in_us,
		fade_out_us: b.fade_out_us,
		segment: batch.bgmSegments.get(b) ?? null,
	}));
	const texts = plan.texts.map((t) => ({
		caption_id: t.caption_id,
		caption_ids: t.caption_ids,
		text: t.text,
		at_us: t.at_us,
		duration_us: t.duration_us,
		x: t.x,
		y: t.y,
		size: t.size,
		color: t.color,
		stroke: t.stroke,
		animation_in: t.animation_in?.preset ?? null,
		animation_out: t.animation_out?.preset ?? null,
		segment: a.batch.textSegments.get(t.caption_id) ?? null,
	}));
	const skippedSfx = plan.skipped.filter((s) => s.what === "sfx").length;
	return {
		schema: REMAKE_SUMMARY_SCHEMA,
		remake: "command",
		reference: a.referenceId,
		source_project: a.sourceProjectDir,
		project: a.projectDir,
		draft: a.draft,
		history: {
			label: REMAKE_LABEL,
			entries: 1,
			revision: a.revision,
			commands: a.commands,
		},
		counts: {
			cuts: cuts.length,
			cuts_by_method: byMethod,
			cuts_filled: cuts.filter((c) => c.filled).length,
			texts: texts.length,
			text_readings: texts.reduce((n, t) => n + t.caption_ids.length, 0),
			text_dropped: plan.skipped.filter((s) => s.what === "text").length,
			text_animation_in: texts.filter((t) => t.animation_in).length,
			sfx_placed: sfx.length,
			sfx_skipped: skippedSfx,
			bgm: bgm.length,
			bgm_status: a.bgm?.segment?.status ?? null,
			skipped: plan.skipped.length,
		},
		bgm,
		sfx,
		cuts,
		texts,
		skipped: plan.skipped,
		notes: plan.notes,
		warnings: batch.warnings,
	};
}
