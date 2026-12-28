import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { researchRoot } from "@fishcut/core/research-root";
import { sha256File } from "../capcut-draft.ts";
import { applyEdit, openDraft } from "../capcut-edit/engine.ts";
import { stopDaemon } from "../capcut-edit/history.ts";
import { probeClip, runInsertCommand } from "../capcut-edit/insert.ts";
import {
	changedInputs,
	type GenerationInputs,
	generationInputs,
} from "./ac-5-inputs.ts";
import type { AcCheck, Runner } from "./types.ts";

// AC-5: a HyperFrames clip and a three.js clip, generated and inserted into a CapCut draft with
// `./fishcut capcut insert`, land at the given time and range, Fishcut renders them there, and CapCut opens the draft.
//
// Built from `packages/core/capcut/fixtures/synthetic-empty` (a draft with no tracks) in this run's folder:
//   1. a 6 s base clip (ffmpeg gradients, smooth and slowly moving, 640x360, 30 fps) goes on the main track at 0 s
//   2. `scripts/capcut-proof/augment/hf-card` (HyperFrames, transparent) goes on a new track at 1 s, its whole 2 s
//   3. `scripts/capcut-proof/augment/three-cube` (three.js through HyperFrames, transparent) goes on a new track at
//      3.5 s, the part 0.5 s-2 s of it (1.5 s)
// The draft `fishcut-test-augment` holds both clips as ProRes 4444 `.mov`. Fishcut's daemon derives playable media
// from those files through the same stacked-alpha path used for preview and export.
//
// Checks, in order; the first that fails ends the item with its reason:
//   draft   the written draft reads back with the 3 video 조각 at the right track, time and range, and the clip files in
//           Resources/fishcut-clips (the shipping ones are ProRes with alpha)
//   render  the same draft is imported (`capcut import`) and exported by Fishcut through a throwaway daemon; the
//           export has the base's size, 180 frames and 6 s
//   frames  five windows of the export are compared (`./fishcut compare --json`) with the same windows of a reference
//           that ffmpeg composes from the base and the clip files (overlay at the given times): outside both clips
//           (before, between, after) and inside each clip. A control reference with both clips 0.5 s late must score
//           below the threshold in each window with a clip: the threshold has to tell the right time from a wrong one
//   open    `<research root>/capcut-augment/opened.json` records the draft's hash and the screenshot of it open in
//           CapCut 9.8.0 (Codex computer use); until this exists the item fails with "CapCut open check pending".
//           It also records the hash of the generation inputs (ac-5-inputs.ts) of the run whose draft CapCut opened;
//           when they differ from the inputs now, the item fails with "CapCut open check stale"

/**
 * Mean frame SSIM every window must reach against the right reference. Measured 2026-11-17 on this Mac, six runs:
 * windows against the right reference 0.974-0.992 (the spread is Fishcut's export encode against the reference
 * encode and run-to-run variation of the Chromium capture); the control with both clips 0.5 s late 0.858-0.945 in the
 * windows that hold a clip. 0.96 sits between the two groups (0.014 above the control, 0.014 below the right place),
 * so it passes a correct place and fails a wrong one.
 */
export const SSIM_MIN = 0.96;

export const WINDOWS = [
	{ id: "before", from: 0.1, to: 0.9, clip: false },
	{ id: "hf", from: 1.1, to: 2.9, clip: true },
	{ id: "between", from: 3.1, to: 3.4, clip: false },
	{ id: "three", from: 3.6, to: 4.9, clip: true },
	{ id: "after", from: 5.1, to: 5.9, clip: false },
] as const;

const DRAFT_NAME = "fishcut-test-augment";
const CAPCUT_VERSION = "9.8.0";
const OPENED_TOOL = "codex-computer-use";
export const OPENED_FILE = "capcut-augment/opened.json";

interface Step {
	readonly ok: boolean;
	readonly why?: string;
}

function sh(
	run: Runner,
	command: readonly string[],
	cwd: string,
	timeoutMs = 600_000,
) {
	return run(command, { cwd, timeoutMs });
}

async function ff(
	run: Runner,
	cwd: string,
	args: readonly string[],
): Promise<Step> {
	const r = await sh(run, [FFMPEG, "-y", "-v", "error", ...args], cwd);
	return r.code === 0
		? { ok: true }
		: {
				ok: false,
				why: `ffmpeg ${args.slice(0, 3).join(" ")}...: ${r.stderr.trim().split("\n").slice(-2).join(" | ")}`,
			};
}

export interface OpenedEvidence {
	readonly screenshot: string;
	readonly capcut_version: string;
	readonly draft: string;
	readonly draft_sha256: string;
	readonly tool: string;
	/** `generationInputs()` of the run whose draft CapCut opened. */
	readonly inputs_sha256: string;
	readonly inputs: Readonly<Record<string, string>>;
}

const REOPEN =
	"run AC-5, open its draft in CapCut again and record it with bun scripts/capcut-proof/record-opened.ts (scripts/capcut-proof/README.md, AC-5)";

/** The recorded evidence that CapCut opened the draft made from `inputs`, or why there is none. */
export function readOpenedEvidence(
	researchDir: string,
	inputs: GenerationInputs,
): { ok: true; evidence: OpenedEvidence } | { ok: false; why: string } {
	const file = join(researchDir, OPENED_FILE);
	const pending = (reason: string) => ({
		ok: false as const,
		why: `CapCut open check pending (${reason})`,
	});
	if (!existsSync(file)) return pending(`no ${file}`);
	let j: Partial<OpenedEvidence> | null;
	try {
		j = JSON.parse(readFileSync(file, "utf8"));
	} catch (e) {
		return pending(`cannot read ${file}: ${(e as Error).message}`);
	}
	if (
		j?.draft !== DRAFT_NAME ||
		j.capcut_version !== CAPCUT_VERSION ||
		j.tool !== OPENED_TOOL ||
		typeof j.screenshot !== "string" ||
		!isAbsolute(j.screenshot) ||
		typeof j.draft_sha256 !== "string" ||
		!/^[a-f0-9]{64}$/.test(j.draft_sha256)
	)
		return pending(
			`${file} needs ${DRAFT_NAME}, CapCut ${CAPCUT_VERSION}, ${OPENED_TOOL}, an absolute screenshot path and draft_sha256`,
		);
	const stale = (reason: string) => ({
		ok: false as const,
		why: `CapCut open check stale (${reason}; ${REOPEN})`,
	});
	if (typeof j.inputs_sha256 !== "string")
		return stale(`${file} records no generation inputs hash`);
	if (j.inputs_sha256 !== inputs.sha256)
		return stale(
			`the generation inputs changed since CapCut opened the draft: ${changedInputs(j.inputs, inputs.entries).join(", ") || "the list itself"}`,
		);

	try {
		const screenshot = statSync(j.screenshot, { throwIfNoEntry: false });
		if (!screenshot?.isFile() || screenshot.size === 0)
			return pending(`screenshot ${j.screenshot} is missing or empty`);
		const info = join(dirname(file), DRAFT_NAME, "draft_info.json");
		if (!existsSync(info) || sha256File(info) !== j.draft_sha256)
			return pending(`draft ${info} is missing or does not match draft_sha256`);
		return { ok: true, evidence: j as OpenedEvidence };
	} catch (e) {
		return pending((e as Error).message);
	}
}

/** The ffmpeg filter graph that composes base + hf clip + three clip; `late` shifts both clips (the control). */
export function referenceGraph(late: number): string {
	return `[1:v]setpts=PTS+${1 + late}/TB[a];[2:v]trim=start=0.5:end=2,setpts=PTS-STARTPTS+${3.5 + late}/TB[b];[0:v][a]overlay=eof_action=pass[x];[x][b]overlay=eof_action=pass[o]`;
}

const messageOf = (e: unknown): string =>
	(e as { error?: { message?: string } }).error?.message ??
	(e as Error).message ??
	String(e);

export const ac5: AcCheck = async (ctx) => {
	// the edits that build the drafts go into a history kept by a throwaway daemon, stopped when the item ends
	const editData = mkdtempSync(join(tmpdir(), "fc-ac5e."));
	try {
		return await ac5Item(ctx, editData);
	} finally {
		await stopDaemon({
			dataDir: editData,
			socket: join(editData, "daemon.sock"),
		}).catch(() => undefined);
		rmSync(editData, { recursive: true, force: true });
	}
};

async function ac5Item(
	{ root, runDir, run }: Parameters<AcCheck>[0],
	editData: string,
): ReturnType<AcCheck> {
	const numbers: { [k: string]: unknown } = {};
	// read before the draft is made, so the hash names the code that made it
	const inputs = generationInputs(root);
	const missing = ffmpegMissing();
	if (missing) return { pass: false, summary: `ffmpeg: ${missing}` };
	const work = join(runDir, "ac-5");
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });
	const media = join(work, "media");
	mkdirSync(media);
	const drafts = join(work, "drafts");
	mkdirSync(drafts);
	const fail = (why: string) => ({
		pass: false,
		summary: `${why}${
			Object.keys(numbers).length
				? ` [${Object.entries(numbers)
						.map(([k, v]) => `${k}=${v}`)
						.join(" ")}]`
				: ""
		}`,
		detail: numbers,
	});

	// ---- the base clip and the two compositions
	const base = join(media, "base.mp4");
	let s: Step = await ff(run, work, [
		"-f",
		"lavfi",
		"-i",
		"gradients=s=640x360:r=30:d=6:speed=0.02:c0=0x203a5c:c1=0xf2c14e:c2=0x6b2d5c:c3=0x2f9e8f:n=4",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		base,
	]);
	if (!s.ok) return fail(s.why ?? "base clip");
	const comps = join(work, "compositions");
	cpSync(join(root, "scripts/capcut-proof/augment"), comps, {
		recursive: true,
	});
	const threeVendor = join(
		root,
		"packages/core/templates/compositions/product-stage/assets/vendor/three.min.js",
	);
	if (!existsSync(threeVendor))
		return fail(`three.js bundle missing: ${threeVendor}`);
	mkdirSync(join(comps, "three-cube/assets"), { recursive: true });
	cpSync(threeVendor, join(comps, "three-cube/assets/three.min.js"));

	// ---- the shipping draft: base, HyperFrames clip, three.js clip
	const seed = join(drafts, "seed");
	cpSync(join(root, "packages/core/capcut/fixtures/synthetic-empty"), seed, {
		recursive: true,
	});
	const flags = (out: string) => ({
		out,
		inPlace: false,
		dryRun: false,
		cwd: work,
		history: { dataDir: editData, socket: join(editData, "daemon.sock") },
	});
	const canvas = {
		name: "capcut canvas set",
		commands: [{ type: "canvas.set", params: { width: 640, height: 360 } }],
	};
	const ship = join(drafts, DRAFT_NAME);
	try {
		await applyEdit(seed, canvas, flags(join(drafts, "step-1")));
		await runInsertCommand(
			join(drafts, "step-1"),
			{ clip: base, at: "0s" },
			flags(join(drafts, "step-2")),
		);
		await runInsertCommand(
			join(drafts, "step-2"),
			{ hf: join(comps, "hf-card"), at: "1s" },
			flags(join(drafts, "step-3")),
		);
		await runInsertCommand(
			join(drafts, "step-3"),
			{ three: join(comps, "three-cube"), at: "3500ms", range: "500ms-2s" },
			flags(ship),
		);
	} catch (e) {
		return fail(`building the draft: ${messageOf(e)}`);
	}

	// ---- draft: the clips are where they should be
	const { doc } = openDraft(ship);
	const segs = doc.tracks.flatMap((t, ti) =>
		t.segments.map((g) => ({ track: ti, seg: g })),
	);
	const want = [
		{ track: 0, at: 0, dur: 6_000_000, inUs: 0 },
		{ track: 1, at: 1_000_000, dur: 2_000_000, inUs: 0 },
		{ track: 2, at: 3_500_000, dur: 1_500_000, inUs: 500_000 },
	];
	const bad = want.findIndex((w) => {
		const g = segs.find(
			(x) => x.track === w.track && x.seg.kind === "video",
		)?.seg;
		return !(
			g &&
			g.at_us === w.at &&
			g.duration_us === w.dur &&
			g.source?.in_us === w.inUs &&
			g.source.out_us === w.inUs + w.dur
		);
	});
	if (doc.tracks.length !== 3 || bad >= 0)
		return fail(
			`draft: the 조각 are not where they should be (${JSON.stringify(segs.map((x) => [x.track, x.seg.kind, x.seg.at_us, x.seg.duration_us]))})`,
		);
	const clipDir = join(ship, "Resources/fishcut-clips");
	const clipFiles = existsSync(clipDir) ? readdirSync(clipDir).sort() : [];
	const hfFile = clipFiles.find((f) => f.startsWith("hf-card-"));
	const threeFile = clipFiles.find((f) => f.startsWith("three-cube-"));
	if (!hfFile || !threeFile)
		return fail(
			`draft: clip files missing in ${clipDir}: ${clipFiles.join(", ")}`,
		);
	const hf = probeClip(join(clipDir, hfFile));
	const three = probeClip(join(clipDir, threeFile));
	numbers.draft = "ok";
	numbers.clips = `hf=${hf.codec}/alpha=${hf.hasAlpha}/${(hf.durationUs / 1e6).toFixed(2)}s,three=${three.codec}/alpha=${three.hasAlpha}/${(three.durationUs / 1e6).toFixed(2)}s`;
	if (
		!(
			hf.hasAlpha &&
			three.hasAlpha &&
			hf.codec === "prores" &&
			three.codec === "prores"
		)
	)
		return fail("draft: the clips are not ProRes with alpha");

	// ---- render the exact CapCut draft through the normal CLI and daemon
	const project = join(work, "project");
	const fishcut = join(root, "fishcut");
	const imported = await sh(
		run,
		[fishcut, "capcut", "import", ship, "--out", project],
		root,
	);
	if (imported.code !== 0)
		return fail(`capcut import: ${imported.stderr.trim().slice(-300)}`);

	const dataDir = mkdtempSync(join(tmpdir(), "fc-ac5."));
	const cli = (args: readonly string[]) =>
		run(
			[
				fishcut,
				"--data-dir",
				dataDir,
				"--socket",
				join(dataDir, "daemon.sock"),
				...args,
			],
			{
				cwd: root,
				env: {
					FISHCUT_PROJECTS_DIR: join(work, "projects"),
					FISHCUT_OUTPUT_DIR: join(work, "results"),
				},
				timeoutMs: 900_000,
			},
		);
	let exportPath = "";
	try {
		const r = await cli(["--project", project, "export", "--wait", "--json"]);
		let j: {
			job?: {
				status?: string;
				error?: string;
				result?: {
					path?: string;
					frames?: number;
					width?: number;
					height?: number;
					duration_us?: number;
				};
			};
		};
		try {
			j = JSON.parse(r.stdout);
		} catch {
			return fail(
				`render: the export printed no JSON (exit ${r.code}): ${r.stderr.trim().slice(-300)}`,
			);
		}
		if (j.job?.status !== "done")
			return fail(
				`render: export ${j.job?.status ?? "?"}: ${j.job?.error ?? r.stderr.trim().slice(-300)}`,
			);
		const res = j.job.result ?? {};
		numbers.render = `${res.width}x${res.height}/frames=${res.frames}/duration_us=${res.duration_us}`;
		if (
			res.width !== 640 ||
			res.height !== 360 ||
			res.frames !== 180 ||
			res.duration_us !== 6_000_000
		)
			return fail("render: the export is not 640x360, 180 frames, 6 s");
		exportPath = resolve(project, res.path ?? "");
		if (!res.path || !existsSync(exportPath) || statSync(exportPath).size === 0)
			return fail(`render: ${exportPath} is missing`);

		// ---- frames: reference composites and the five windows
		const refs = join(work, "refs");
		mkdirSync(refs);
		for (const [name, late] of [
			["right", 0],
			["late", 0.5],
		] as const) {
			s = await ff(run, work, [
				"-i",
				base,
				"-i",
				join(clipDir, hfFile),
				"-i",
				join(clipDir, threeFile),
				"-filter_complex",
				referenceGraph(late),
				"-map",
				"[o]",
				"-r",
				"30",
				"-t",
				"6",
				"-c:v",
				"libx264",
				"-crf",
				"10",
				"-pix_fmt",
				"yuv420p",
				join(refs, `${name}.mp4`),
			]);
			if (!s.ok) return fail(`frames: ${s.why}`);
		}
		const score = async (a: string, b: string) => {
			const c = await sh(
				run,
				[join(root, "fishcut"), "compare", a, b, "--json"],
				root,
			);
			try {
				return (JSON.parse(c.stdout) as { ssim: { mean: number } }).ssim.mean;
			} catch {
				return undefined;
			}
		};
		const results: {
			id: string;
			clip: boolean;
			right?: number | undefined;
			late?: number | undefined;
		}[] = [];
		for (const w of WINDOWS) {
			const files = {
				render: join(refs, `${w.id}-render.mp4`),
				right: join(refs, `${w.id}-right.mp4`),
				late: join(refs, `${w.id}-late.mp4`),
			};
			for (const [k, from] of [
				["render", exportPath],
				["right", join(refs, "right.mp4")],
				["late", join(refs, "late.mp4")],
			] as const) {
				s = await ff(run, work, [
					"-ss",
					String(w.from),
					"-to",
					String(w.to),
					"-i",
					from,
					"-c:v",
					"libx264",
					"-crf",
					"10",
					"-pix_fmt",
					"yuv420p",
					files[k],
				]);
				if (!s.ok) return fail(`frames: ${s.why}`);
			}
			results.push({
				id: w.id,
				clip: w.clip,
				right: await score(files.render, files.right),
				late: await score(files.render, files.late),
			});
		}
		numbers.windows = results
			.map((r) => `${r.id}=${r.right?.toFixed(3)}/late=${r.late?.toFixed(3)}`)
			.join(",");
		const unreadable = results.find(
			(r) => r.right === undefined || r.late === undefined,
		);
		if (unreadable)
			return fail(`frames: compare gave no SSIM for window ${unreadable.id}`);
		const weak = results.find((r) => (r.right as number) < SSIM_MIN);
		if (weak)
			return fail(
				`frames: window ${weak.id} scores ${(weak.right as number).toFixed(3)} against the right place, below ${SSIM_MIN}`,
			);
		const loose = results.find((r) => r.clip && (r.late as number) >= SSIM_MIN);
		if (loose)
			return fail(
				`frames: the control (clips 0.5 s late) scores ${(loose.late as number).toFixed(3)} in window ${loose.id}, not below ${SSIM_MIN}: the threshold cannot tell the right time from a wrong one`,
			);

		// ---- CapCut opens it (evidence recorded through Codex computer use)
		const detail = { numbers, results, draft_path: ship, inputs };
		const opened = readOpenedEvidence(researchRoot(root), inputs);
		if (!opened.ok) return { ...fail(opened.why), detail };
		return {
			pass: true,
			summary: `draft ok, render ok, windows ${numbers.windows}, CapCut ${opened.evidence.capcut_version} opened it (${opened.evidence.screenshot})`,
			detail: { ...detail, evidence: opened.evidence },
		};
	} finally {
		await cli(["stop"]).catch(() => undefined);
		rmSync(dataDir, { recursive: true, force: true });
	}
}

/**
 * Writes `<research root>/capcut-augment/opened.json` after CapCut opened the draft of an AC-5 run (`report`, that run's
 * ac-5.json). Refuses when the generation inputs changed since that run, or when the preserved draft is not that run's
 * draft, so the recorded hash always names the code that made the draft CapCut opened.
 */
export function recordOpenedEvidence(o: {
	readonly root: string;
	readonly researchDir: string;
	readonly report: string;
	readonly screenshot: string;
}): OpenedEvidence {
	let report: {
		ac?: unknown;
		detail?: { draft_path?: unknown; inputs?: Partial<GenerationInputs> };
	} | null;
	try {
		report = JSON.parse(readFileSync(o.report, "utf8"));
	} catch (e) {
		throw new Error(`cannot read ${o.report}: ${(e as Error).message}`);
	}
	const detail = report?.ac === 5 ? (report.detail ?? {}) : {};
	const runInputs = detail.inputs;
	if (
		typeof detail.draft_path !== "string" ||
		typeof runInputs?.sha256 !== "string" ||
		typeof runInputs.entries !== "object"
	)
		throw new Error(
			`${o.report} is not the ac-5.json of an AC-5 run that reached the CapCut open step (no detail.draft_path and detail.inputs)`,
		);
	const now = generationInputs(o.root);
	if (runInputs.sha256 !== now.sha256)
		throw new Error(
			`the generation inputs changed since that run (${changedInputs(runInputs.entries, now.entries).join(", ")}): run AC-5 again and open its draft`,
		);
	const shot = isAbsolute(o.screenshot)
		? statSync(o.screenshot, { throwIfNoEntry: false })
		: undefined;
	if (!shot?.isFile() || shot.size === 0)
		throw new Error(
			`screenshot ${o.screenshot} must be an absolute path to a non-empty file`,
		);
	const file = join(o.researchDir, OPENED_FILE);
	const preserved = join(dirname(file), DRAFT_NAME, "draft_info.json");
	const runDraft = join(detail.draft_path, "draft_info.json");
	if (!existsSync(preserved))
		throw new Error(
			`preserve the draft before CapCut saves it: ${preserved} is missing`,
		);
	if (!existsSync(runDraft) || sha256File(preserved) !== sha256File(runDraft))
		throw new Error(`${preserved} is not the draft of that run (${runDraft})`);
	const evidence: OpenedEvidence = {
		screenshot: o.screenshot,
		capcut_version: CAPCUT_VERSION,
		draft: DRAFT_NAME,
		draft_sha256: sha256File(preserved),
		tool: OPENED_TOOL,
		inputs_sha256: now.sha256,
		inputs: now.entries,
	};
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(`${file}.tmp`, `${JSON.stringify(evidence, null, 2)}\n`);
	renameSync(`${file}.tmp`, file);
	return evidence;
}
