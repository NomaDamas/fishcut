// `capcut` command group: every CapCut operation of Fishcut goes through `./fishcut capcut <subcommand>`.
//   capcut proof [--ac N] [--skip-proof] [--calibrate]
//       run the Proof of goal capcut-render (AC-1 .. AC-6, or one with --ac N): one `PASS|FAIL AC-n ...` line per item,
//       report.json and ac-<n>.json under .capcut-proof/<timestamp>/, exit 0 only when every requested item passed.
//       --skip-proof (dev only): AC-6 does not run scripts/proof.sh and so can never pass.
//   capcut resources <draft folder | draft_info.json> [--json]
//       classify every resource of one draft (rendered, local-cache, user-media, not-supported; docs/capcut/).
//   capcut render <draft folder | draft_info.json> --out <video>
//       import into a private project, then render through the daemon.
//   capcut loudness <draft folder | draft_info.json> [--json]
//       the loudness of the draft's whole mix and of each track and 조각, from a mix rebuilt from the draft's sounds
//       (not a CapCut export measurement); files only, no daemon, the draft is not changed.
//   capcut check <draft folder>... [--media-root <folder>]... [--json]
//       read the files of written drafts before one is handed over: one timeline id in five places, media paths that
//       exist outside temporary folders and other drafts (#2444); files only, no daemon, nothing is changed. Exit 0
//       ready, 1 not ready or a file unreadable, 2 wrong command line (capcut-check.ts).
//   capcut import <draft folder> --out <project dir>
//       make a Fishcut project folder from a CapCut draft (document.json, media/, capcut-source/).
//   capcut write <project dir> --out <draft dir> [--name <draft name>]
//       write the project as a new CapCut draft folder (never an existing draft; in CapCut's own drafts folder only
//       a dated production name or a reserved test name).
// The edit commands (`capcut <group> <verb>`, `capcut insert`, `capcut undo|redo`) put each edit into the daemon's
// history of the draft (capcut-edit/history.ts); proof, resources, import, write and show do not talk to the daemon.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { summarize } from "@fishcut/core/capcut";
import { rejectionOf } from "@fishcut/core/capcut/media-check";
import { CHECK_FLAGS, CHECK_USAGE, runCheck } from "./capcut-check.ts";
import { importDraft, writeDraft } from "./capcut-draft.ts";
import { COMMON_FLAGS, EDIT_FLAGS } from "./capcut-edit/commands.ts";
import { leftoverWarnings, userPath } from "./capcut-edit/engine.ts";
import { editHelp, isEditCommand, runEdit } from "./capcut-edit/index.ts";
import { loudnessLines, measureDraftLoudness } from "./capcut-loudness.ts";
import { REGISTRY } from "./capcut-proof/registry.ts";
import { runProof } from "./capcut-proof/run.ts";
import { CAPCUT_RENDER_FLAGS, renderCapcutDraft } from "./capcut-render.ts";
import {
	classifyFile,
	countClasses,
	countsLine,
	draftInfoPath,
	rootOfTimeline,
} from "./capcut-resources.ts";
import { runTrash } from "./capcut-trash.ts";
import { failure } from "./client.ts";

/** Warnings about the swap folders a stopped write left beside the draft `input` names (its folder or a timeline file). */
function leftoversOf(input: string): string[] {
	const st = statSync(input, { throwIfNoEntry: false });
	if (!st) return [];
	return leftoverWarnings(st.isDirectory() ? input : rootOfTimeline(input));
}

export const CAPCUT_USAGE = `  capcut proof [--ac N] [--skip-proof] [--calibrate]
                                 the capcut-render Proof: one PASS|FAIL AC-n line per item (AC-1..AC-6; --ac N runs
                                 one); report.json and per-item files under .capcut-proof/<timestamp>/ (git-ignored);
                                 exit 0 only when every requested item passed. --skip-proof (dev only) skips
                                 scripts/proof.sh inside AC-6, which then fails by design. --calibrate (AC-2 only, needs the
                                 throwaway daemon, scripts/capcut-proof/env-up.sh) also renders every test draft
                                 twice and broken controls of each, and writes the noise floor and what each
                                 metric catches into ac-2.json
  capcut resources <draft folder | draft_info.json> [--json]
                                 classify every resource of one CapCut draft as rendered, local-cache (a file in the
                                 CapCut cache that Fishcut draws), user-media or not-supported (a kind Fishcut does not
                                 draw is not-supported even when its file is in the cache; reason and feature id per
                                 resource; docs/capcut/feature-table.md, docs/capcut/unsupported.md). Reads the file;
                                 no daemon. Exit 1 if any is unclassified
  capcut loudness <draft folder | draft_info.json> [--json]
                                 how loud the draft's whole mix is, from a mix rebuilt from its sound files and
                                 read with the pinned ffmpeg ebur128 (NOT a measurement of a CapCut export): whole
                                 mix, each track and asset kind, and each 조각 mixed alone at its place with its
                                 volume dB, speed, highest momentary loudness and true peak, the loudest and the
                                 quietest marked, 조각 that do not sound (volume 0, muted track, off, no audio
                                 stream, silent) listed with the reason. The sum is not limited, so a peak over
                                 0 dBFS shows. Reads the files; no daemon; the draft is not changed
${CHECK_USAGE}
  capcut import <draft folder> --out <project dir>
                                 make a Fishcut project folder from a CapCut draft: document.json, the media files
                                 that exist on this Mac (media/; files of this Mac's CapCut cache are linked, not
                                 copied, and stay out of a project bundle), and a copy of the draft (capcut-source/, the
                                 writer's spelling donor). Media missing here comes in as a CapCut 조각 that draws
                                 nothing. --out must be new or empty; no daemon
  capcut render <draft folder | draft_info.json> --out <new .mp4 or .mov>
                                 render through the daemon, without changing the draft. Report every unsupported
                                 resource and drawing difference. Optional: --resolution R --codec C --fps F
                                 --bitrate B [--bitrate-kbps K] or --crf N. --project-out D keeps the imported project;
                                 --out may then be D/exports/render.<container>. --json prints one result object
  capcut write <project dir> --out <draft dir> [--name <draft name>]
                                 write the project as a new CapCut draft folder. Refuses an existing draft; inside
                                 CapCut's drafts folder use fishcut-yymmdd-<topic> (fishcut-test-* for tests). Pass the
                                 drafts folder itself to name the copy from today's date and --name or the project's name
                                 (-v2, -v3, ... when taken). A
                                 document the draft cannot hold (a solid 조각, a new track) is refused with every cause
  capcut trash <draft folder> [--confirm]
                                 move a FINISHED CapCut draft folder to the macOS Trash (초안 삭제, #2084), through the
                                 daemon (the same call as the card menu of a 완료 영상). Only a draft whose Fishcut
                                 project has a complete publish record; CapCut must be quit (a folder removed while it
                                 runs stays in CapCut's list); refused for a draft that is open, one in CapCut's cloud
                                 and any folder that is not a draft directly in CapCut's drafts folder. CapCut's own
                                 list and recycle bin are not touched, and the move can be undone from the Trash.
                                 Without --confirm nothing is moved: it says whether the draft would be, and why not
${editHelp()}`;

const CAPCUT_OPTIONS = {
	ac: { type: "string" },
	"skip-proof": { type: "boolean" },
	calibrate: { type: "boolean" },
	...COMMON_FLAGS,
	...EDIT_FLAGS,
	...CAPCUT_RENDER_FLAGS,
	// 초안 삭제 (#2084): the person's confirmation of the one draft named
	confirm: { type: "boolean" },
	// the daemon endpoint for edits and renders, using the CLI's global flags
	"data-dir": { type: "string" },
	socket: { type: "string" },
} as const;

export interface CapcutArgvIo extends CapcutIo {
	cwd: string;
	err?(text: string): void;
}

/**
 * The flags a command line may carry before its words are told apart: the group's and `capcut check`'s own. Only for
 * finding the words (a flag this table does not know turns its value into a word, `--media-root X capcut ...`); every
 * command still reads its own line with its own table, so `capcut resources --media-root X` is refused.
 */
const WORD_FLAGS = { ...CAPCUT_OPTIONS, ...CHECK_FLAGS } as const;

/** The words of a command line, flags (and their values) left out. */
function wordsOf(argv: readonly string[]): string[] {
	return parseArgs({
		args: [...argv],
		options: WORD_FLAGS,
		allowPositionals: true,
		strict: false,
	}).positionals;
}

/** True when the command line is `capcut check ...`, wherever the flags stand. */
function isCheckArgv(argv: readonly string[]): boolean {
	const [group, sub] = wordsOf(argv);
	return group === "capcut" && sub === "check";
}

/** True when the first word of the command line (after global flags) is `capcut`. */
export function isCapcutArgv(argv: readonly string[]): boolean {
	return wordsOf(argv)[0] === "capcut";
}

/** Parses a whole `capcut ...` command line (its flags are this group's own) and runs it. */
export async function runCapcutArgv(
	argv: readonly string[],
	io: CapcutArgvIo,
): Promise<number> {
	// its own flags and its own exit code for a wrong command line (2), so it is read before the group's flags are
	if (isCheckArgv(argv)) return runCheck(argv, io);
	const { values, positionals, tokens } = parseArgs({
		args: [...argv],
		options: CAPCUT_OPTIONS,
		allowPositionals: true,
		tokens: true,
	});
	const args = positionals.slice(1);
	const json = values.json === true;
	if (values.help) {
		io.out(CAPCUT_USAGE);
		return 0;
	}
	if (
		values["dry-run"] &&
		(!isEditCommand(args[0]) || args[0] === "show" || args[0] === "link")
	)
		throw failure("usage", `capcut ${args[0] ?? ""} has no --dry-run`, {
			next: ["capcut", "--help"],
		});
	if (args[0] === "render") {
		const allowed = new Set([
			...Object.keys(CAPCUT_RENDER_FLAGS),
			"out",
			"json",
			"help",
			"fps",
			"data-dir",
			"socket",
		]);
		const unknown = tokens.find(
			(t) => t.kind === "option" && !allowed.has(t.name),
		);
		if (unknown?.kind === "option")
			throw failure("usage", `capcut render does not take --${unknown.name}`);
		const [, draft, ...rest] = args;
		if (!draft || rest.length > 0 || !values.out)
			throw failure(
				"usage",
				"capcut render takes one draft and --out <new .mp4 or .mov>",
			);
		const settings: Record<string, unknown> = {};
		for (const k of ["codec", "resolution", "fps", "bitrate"] as const)
			if (values[k] !== undefined) settings[k] = values[k];
		if (values.crf !== undefined) settings.crf = Number(values.crf);
		if (values["bitrate-kbps"] !== undefined)
			settings.bitrate_kbps = Number(values["bitrate-kbps"]);
		const projectOut = values["project-out"];
		const source = userPath(draft, io.cwd);
		const result = await renderCapcutDraft(source, {
			out: userPath(values.out, io.cwd),
			projectOut: projectOut ? userPath(projectOut, io.cwd) : undefined,
			settings,
			dataDir: values["data-dir"],
			socket: values.socket,
			start: values["no-start"] !== true,
			notice: io.err,
		});
		const warnings = leftoversOf(source);
		if (json) io.out(JSON.stringify({ ...result, warnings }));
		else {
			io.out(
				`rendered ${result.path} (${result.width}x${result.height}, ${result.frames} frames)${result.has_limitations ? " with limitations" : ""}`,
			);
			for (const r of result.not_supported)
				io.out(`not-supported ${r.feature} ${r.kind}: ${r.reason}`);
			for (const r of result.not_drawn)
				io.out(`not drawn as specified ${r.id}: ${r.what}`);
			if (result.has_limitations)
				io.out(
					`unclassified=${result.unclassified} dangling=${result.dangling} layer_conflicts=${result.layer_conflicts}`,
				);
			if (result.project) io.out(`project ${result.project}`);
			for (const w of warnings) io.out(`warning: ${w}`);
		}
		return 0;
	}
	if (args[0] === "loudness") {
		const allowed = new Set(["json", "help"]);
		const unknown = tokens.find(
			(t) => t.kind === "option" && !allowed.has(t.name),
		);
		if (unknown?.kind === "option")
			throw failure(
				"usage",
				`capcut loudness does not take --${unknown.name}`,
				{
					next: ["capcut", "--help"],
				},
			);
		const [, draft, ...rest] = args;
		if (!draft || rest.length > 0)
			throw failure(
				"usage",
				"capcut loudness takes one draft folder or draft_info.json",
				{ next: ["capcut", "--help"] },
			);
		const source = userPath(draft, io.cwd);
		const result = await measureDraftLoudness(source, {
			cwd: io.cwd,
			...(io.err ? { notice: io.err } : {}),
		});
		const warnings = leftoversOf(source);
		if (json) io.out(JSON.stringify({ ok: true, ...result, warnings }));
		else {
			for (const line of loudnessLines(result)) io.out(line);
			for (const w of warnings) io.out(`warning: ${w}`);
		}
		return 0;
	}
	if (args[0] === "trash") {
		const allowed = new Set(["confirm", "json", "help", "data-dir", "socket"]);
		const unknown = tokens.find(
			(t) => t.kind === "option" && !allowed.has(t.name),
		);
		if (unknown?.kind === "option")
			throw failure("usage", `capcut trash does not take --${unknown.name}`, {
				next: ["capcut", "--help"],
			});
		return await runTrash(
			args.slice(1),
			{
				confirm: values.confirm === true,
				json,
				dataDir: values["data-dir"],
				socket: values.socket,
			},
			{
				out: io.out.bind(io),
				cwd: io.cwd,
				...(io.err ? { notice: io.err } : {}),
			},
		);
	}
	if (isEditCommand(args[0]))
		return await runEdit({ positionals: args, values, json, cwd: io.cwd }, io);
	if (values.project !== undefined)
		throw failure(
			"usage",
			`capcut ${args[0] ?? ""} does not take --project (it takes link, show and the edit commands)`,
			{ next: ["capcut", "--help"] },
		);
	return runCapcut(
		args,
		{
			ac: values.ac,
			skipProof: values["skip-proof"],
			calibrate: values.calibrate,
			json,
			out: values.out ? userPath(values.out, io.cwd) : undefined,
			name: values.name,
		},
		io,
	);
}

/** The repository root of this program (apps/cli/src/capcut.ts is three folders below it). */
const PROGRAM_ROOT = resolve(import.meta.dir, "../../..");

export interface CapcutIo {
	out(text: string): void;
}

export interface CapcutOptions {
	readonly ac?: string | undefined;
	readonly skipProof?: boolean | undefined;
	readonly calibrate?: boolean | undefined;
	readonly json: boolean;
	readonly root?: string;
	readonly out?: string | undefined;
	readonly name?: string | undefined;
}

/** `--ac 3` or `--ac AC-3` -> 3. */
export function parseAc(input: string): number {
	const n = Number(input.replace(/^ac-/i, ""));
	if (!Number.isInteger(n) || !REGISTRY.some((e) => e.id === n))
		throw failure(
			"usage",
			`--ac takes ${REGISTRY.map((e) => e.id).join(", ")} (or AC-n), not "${input}"`,
			{ next: ["capcut", "proof", "--ac", "1"] },
		);
	return n;
}

export async function runCapcut(
	args: readonly string[],
	options: CapcutOptions,
	io: CapcutIo,
): Promise<number> {
	const [sub, ...rest] = args;
	if (sub === "resources") return runResources(rest, options, io);
	if (sub === "import") return runImport(rest, options, io);
	if (sub === "write") return runWrite(rest, options, io);
	if (sub !== "proof" || rest.length > 0)
		throw failure(
			"usage",
			sub === undefined
				? "capcut needs a subcommand: proof, resources, loudness, check, render, import, write, trash, show, or an edit command (capcut --help)"
				: `unknown capcut subcommand "${args.join(" ")}" (capcut --help lists them)`,
			{ next: ["--help"] },
		);
	const report = await runProof({
		root: options.root ?? PROGRAM_ROOT,
		only: options.ac === undefined ? [] : [parseAc(options.ac)],
		skipProof: options.skipProof === true,
		calibrate: options.calibrate === true,
	});
	if (options.json) io.out(JSON.stringify({ ok: report.passed, ...report }));
	else for (const r of report.results) io.out(r.line);
	return report.passed ? 0 : 1;
}

function runResources(
	rest: readonly string[],
	options: CapcutOptions,
	io: CapcutIo,
): number {
	const [target, ...extra] = rest;
	if (!target || extra.length > 0)
		throw failure(
			"usage",
			"capcut resources takes one draft folder or draft_info.json",
			{
				next: ["--help"],
			},
		);
	let file: string;
	try {
		file = draftInfoPath(target);
	} catch (error) {
		throw failure(
			"not_found",
			error instanceof Error ? error.message : String(error),
			{
				next: ["--help"],
			},
		);
	}
	const result = classifyFile(file, { rejected: rejectionOf });
	const counts = countClasses(result.records);
	const warnings = leftoversOf(file);
	if (options.json) {
		io.out(
			JSON.stringify({
				ok: result.unclassified === 0,
				file,
				counts,
				summary: summarize(result.records),
				dangling: result.dangling,
				unclassified: result.unclassified,
				records: result.records,
				warnings,
			}),
		);
	} else {
		for (const r of result.records) {
			const where =
				r.present === null
					? r.location
					: `${r.location}, ${r.present ? "present" : "missing"}`;
			io.out(
				`${r.class.padEnd(13)} ${r.feature.padEnd(18)} ${`${r.kind}${r.role === "item" ? "" : `.${r.role}`}`.padEnd(30)} ${r.reason} [${where}]`,
			);
		}
		io.out(
			`${result.records.length} resources: ${countsLine(counts)} unclassified=${result.unclassified} dangling=${result.dangling}`,
		);
		for (const w of warnings) io.out(`warning: ${w}`);
	}
	return result.unclassified === 0 ? 0 : 1;
}

function runImport(
	rest: readonly string[],
	options: CapcutOptions,
	io: CapcutIo,
): number {
	const [draft, ...extra] = rest;
	if (!draft || extra.length > 0 || !options.out)
		throw failure(
			"usage",
			"capcut import takes one draft folder and --out <project dir>",
			{
				next: ["--help"],
			},
		);
	const r = importDraft(draft, options.out);
	const warnings = leftoversOf(resolve(draft));
	if (options.json) io.out(JSON.stringify({ ok: true, ...r, warnings }));
	else {
		const kinds = Object.entries(r.byKind)
			.map(([k, n]) => `${k}=${n}`)
			.join(" ");
		io.out(
			`imported ${r.name || "(unnamed)"}: segments=${r.segments} ${kinds} media_present=${r.mediaPresent} media_missing=${r.mediaMissing} media_rejected=${r.mediaRejected} copied=${r.mediaCopied}`,
		);
		for (const n of r.notDrawn) io.out(`not drawn ${n.id}: ${n.what}`);
		if (r.layerConflicts > 0)
			io.out(
				`layer conflicts: ${r.layerConflicts} overlapping pairs keep one track order, CapCut's draw order differs`,
			);
		io.out(`project ${r.project}`);
		for (const w of warnings) io.out(`warning: ${w}`);
	}
	return 0;
}

function runWrite(
	rest: readonly string[],
	options: CapcutOptions,
	io: CapcutIo,
): number {
	const [project, ...extra] = rest;
	if (!project || extra.length > 0 || !options.out)
		throw failure(
			"usage",
			"capcut write takes one project folder and --out <draft dir>",
			{
				next: ["--help"],
			},
		);
	const r = writeDraft(project, options.out, options.name);
	// the folder it wrote, after the write
	const warnings = leftoversOf(r.draft);
	if (options.json) io.out(JSON.stringify({ ok: true, ...r, warnings }));
	else {
		io.out(
			`wrote ${r.draft}: name=${r.name} files=${r.files} bytes=${r.bytes}`,
		);
		for (const w of warnings) io.out(`warning: ${w}`);
	}
	return 0;
}
