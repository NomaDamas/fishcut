// Entry of the edit commands: `capcut show` and every command of the registry (commands.ts).

import { canonicalPath, draftOpenState } from "@fishcut/core/capcut/draft-sync";
import { CliFailure, capcutFailure, failure } from "../client.ts";
import {
	type AssetCommand,
	runAssetCommand,
	runBeatsSet,
	runCoverSet,
	runFilterTrackAdd,
	runFreezeCommand,
} from "./asset.ts";
import { type GenerateResult, runCaptionGenerate } from "./caption-generate.ts";
import {
	COMMANDS,
	type EditValues,
	findSpec,
	isEditGroup,
} from "./commands.ts";
import { runEffectAdd } from "./effect.ts";
import {
	applyEdit,
	changeLine,
	type EditFlags,
	type EditResult,
	leftoverWarnings,
	moveHistory,
	openDraft,
	segmentFacts,
} from "./engine.ts";
import { runInsertCommand } from "./insert.ts";
import {
	linkDraft,
	linkLines,
	type ProvenanceFlags,
	projectView,
	readProject,
	viewLines,
} from "./provenance.ts";
import { runReverseCommand } from "./reverse.ts";
import { runTextCommand, TEXT_COMMAND_NAMES } from "./text-commands.ts";
import { runTransitionSet } from "./transition.ts";
import { formatTime } from "./units.ts";

export { COMMANDS, editHelp, isEditGroup, isReady } from "./commands.ts";

export interface EditIo {
	out(text: string): void;
	/** A notice that is not the result (the daemon that keeps the history was started). */
	err?(text: string): void;
}

export interface EditArgs {
	readonly positionals: readonly string[];
	readonly values: EditValues & {
		out?: string | undefined;
		"in-place"?: boolean | undefined;
		"dry-run"?: boolean | undefined;
		"backup-dir"?: string | undefined;
		"data-dir"?: string | undefined;
		socket?: string | undefined;
		project?: string | undefined;
	};
	readonly json: boolean;
	readonly cwd: string;
}

export function isEditCommand(sub: string | undefined): boolean {
	return (
		sub === "show" ||
		sub === "link" ||
		sub === "insert" ||
		sub === "undo" ||
		sub === "redo" ||
		(sub !== undefined && isEditGroup(sub))
	);
}

/** The write flags of every edit, and where the daemon that keeps the history is. */
function flagsOf(args: EditArgs, io: EditIo): EditFlags {
	const v = args.values;
	return {
		out: v.out,
		inPlace: v["in-place"] === true,
		dryRun: v["dry-run"] === true,
		backupDir: v["backup-dir"],
		cwd: args.cwd,
		history: {
			dataDir: v["data-dir"],
			socket: v.socket,
			notice: (line) => (io.err ?? io.out)(line),
		},
	};
}

/** The one draft folder a command takes after its words. */
function oneDraft(args: EditArgs, words: number, usage: string): string {
	const [draft, ...extra] = args.positionals.slice(words);
	if (!draft || extra.length > 0)
		throw capcutFailure("usage", `capcut ${usage}`);
	return draft;
}

/** `capcut insert`: renders or converts a clip, then puts it in as a core edit. */
function runInsert(args: EditArgs, io: EditIo): Promise<EditResult> {
	const draft = oneDraft(args, 1, "insert takes one draft folder, then flags");
	const v = args.values;
	return runInsertCommand(
		draft,
		{
			clip: v.clip,
			hf: v.hf,
			three: v.three,
			opaque: v.opaque,
			alphaFormat: v["alpha-format"],
			at: v.at,
			duration: v.duration,
			range: v.range,
			track: v.track,
		},
		flagsOf(args, io),
	);
}

/** The commands that build their core commands from files and the cache (not from the registry's `build`). */
function runFileCommand(
	name: string,
	args: EditArgs,
	io: EditIo,
): Promise<EditResult> {
	const draft = oneDraft(args, 2, `${name} takes one draft folder, then flags`);
	const v = args.values;
	const flags = flagsOf(args, io);
	// each takes the flags its own args type names, under the same names
	switch (name) {
		case "beats set":
			return runBeatsSet(draft, v, flags);
		case "effect add":
			return runEffectAdd(draft, v, flags);
		case "transition set":
			return runTransitionSet(draft, v, flags);
		case "cover set":
			return runCoverSet(draft, v, flags);
		case "filter-track add":
			return runFilterTrackAdd(draft, v, flags);
		case "segment reverse":
			return runReverseCommand(draft, v.segment, v.file, flags);
		case "segment freeze":
			return runFreezeCommand(draft, v, flags);
		default:
			return runAssetCommand(name as AssetCommand, draft, v, flags);
	}
}

/** `capcut undo|redo <draft>`: one step of the draft's Fishcut history, written into the draft. */
async function runMove(
	way: "undo" | "redo",
	args: EditArgs,
	io: EditIo,
): Promise<number> {
	const draft = oneDraft(
		args,
		1,
		`${way} takes one draft folder (and --in-place unless it is a fishcut-test-* draft)`,
	);
	const r = withLeftovers(await moveHistory(way, draft, flagsOf(args, io)));
	if (args.json) io.out(JSON.stringify(r));
	else if (r.moved.length === 0) {
		io.out(`nothing to ${way}`);
		for (const w of r.warnings) io.out(`warning: ${w}`);
	} else {
		io.out(`${way === "undo" ? "undid" : "redid"} ${r.moved.join(", ")}`);
		print(r, false, io);
	}
	return 0;
}

/** The flags of the project record (`--project`), or undefined when the command was not given one. */
function provenanceFlags(
	args: EditArgs,
	io: EditIo,
): ProvenanceFlags | undefined {
	const v = args.values;
	if (v.project === undefined) return undefined;
	return {
		project: v.project,
		cwd: args.cwd,
		dataDir: v["data-dir"],
		socket: v.socket,
		notice: (line) => (io.err ?? io.out)(line),
	};
}

/**
 * Prints the edit and, when it wrote a draft and `--project` names a project, links that draft to the project and
 * records its sounds (provenance.ts). The draft is already written then, so a failed record is reported as such and
 * the exit code is 1; `capcut link` repeats the record.
 */
async function finishEdit(
	r: EditResult,
	args: EditArgs,
	io: EditIo,
): Promise<number> {
	const flags = provenanceFlags(args, io);
	if (!flags || !r.changed || r.dry_run || r.target === null) {
		print(r, args.json, io);
		return 0;
	}
	try {
		const record = await linkDraft(r.target, flags);
		if (args.json) io.out(JSON.stringify({ ...r, provenance: record }));
		else {
			print(r, false, io);
			for (const line of linkLines(record)) io.out(line);
		}
		return 0;
	} catch (e) {
		const message = e instanceof CliFailure ? e.error.message : String(e);
		const provenanceError =
			e instanceof CliFailure
				? e.error
				: failure("provenance_failed", message, { retryable: true }).error;
		if (args.json) {
			io.out(
				JSON.stringify({
					ok: false,
					error: provenanceError,
					result: r,
				}),
			);
		} else {
			print(r, false, io);
			(io.err ?? io.out)(
				`error ${provenanceError.code}: the draft was written but the project record failed (${message}); run: capcut link ${r.target} --project ${flags.project}`,
			);
		}
		return 1;
	}
}

/** `capcut link <draft> --project <dir>`: the link and the sounds of the draft, recorded in the project. */
async function runLink(args: EditArgs, io: EditIo): Promise<number> {
	const draft = oneDraft(
		args,
		1,
		"link takes one draft folder and --project <dir>",
	);
	const flags = provenanceFlags(args, io);
	if (!flags)
		throw capcutFailure(
			"usage",
			"capcut link needs --project <Fishcut project folder>",
		);
	const record = await linkDraft(draft, flags);
	if (args.json) io.out(JSON.stringify({ ok: true, ...record }));
	else for (const line of linkLines(record)) io.out(line);
	return 0;
}

export async function runEdit(args: EditArgs, io: EditIo): Promise<number> {
	const [group, verb] = args.positionals;
	if (group === "show") return runShow(args, io);
	if (group === "link") return runLink(args, io);
	if (group === "undo" || group === "redo") {
		if (args.values.project !== undefined)
			throw capcutFailure(
				"usage",
				`capcut ${group} does not take --project (records are never taken back by ${group}; the project's own history has the link)`,
			);
		return runMove(group, args, io);
	}
	if (group === "insert")
		return finishEdit(withLeftovers(await runInsert(args, io)), args, io);
	const spec = group && verb ? findSpec(group, verb) : undefined;
	if (!spec)
		throw capcutFailure(
			"usage",
			`unknown capcut command "${[group, verb].filter(Boolean).join(" ")}" (known: show, link, insert, undo, redo, ${COMMANDS.map((c) => c.name).join(", ")})`,
		);
	const draft = () =>
		oneDraft(
			args,
			2,
			`${spec.name} takes one draft folder, then flags: ${spec.usage}`,
		);
	let result: EditResult;
	if (spec.name === "caption generate") {
		const generated = withLeftovers(
			await runCaptionGenerate(draft(), args.values, flagsOf(args, io)),
		);
		if (!args.json) io.out(jobLine(generated.job));
		return finishEdit(generated, args, io);
	}
	if ((TEXT_COMMAND_NAMES as readonly string[]).includes(spec.name))
		result = await runTextCommand(
			spec.name,
			draft(),
			args.values,
			flagsOf(args, io),
		);
	else if (spec.build === undefined)
		result = await runFileCommand(spec.name, args, io);
	else {
		const build = spec.build;
		result = await applyEdit(
			draft(),
			(doc) => {
				const built = build({ doc, v: args.values });
				return {
					name: `capcut ${spec.name}`,
					commands: built.commands,
					...(spec.needsMapping === undefined
						? {}
						: { needsMapping: spec.needsMapping }),
					...(built.warnings === undefined ? {} : { warnings: built.warnings }),
				};
			},
			flagsOf(args, io),
		);
	}
	return finishEdit(withLeftovers(result), args, io);
}

/** What the 자동 자막 job of `caption generate` did, in one line before the edit's own lines. */
function jobLine(j: GenerateResult["job"]): string {
	return `자동 자막 (job ${j.id}, ${j.model}, ${j.language}): ${j.captions} caption${j.captions === 1 ? "" : "s"} from ${j.heard_words} heard word${j.heard_words === 1 ? "" : "s"} in ${j.files} file${j.files === 1 ? "" : "s"}${j.removed > 0 ? `, ${j.removed} removed first` : ""}; ${j.starts_moved} start${j.starts_moved === 1 ? "" : "s"} moved to a pause's end (pauses measured in ${j.pauses_measured} of ${j.files})`;
}

/** The result with the warnings about swap folders a stopped write left beside its draft (after the write). */
function withLeftovers<T extends EditResult>(r: T): T {
	const more = leftoverWarnings(r.draft);
	return more.length === 0 ? r : { ...r, warnings: [...r.warnings, ...more] };
}

function print(r: EditResult, json: boolean, io: EditIo): void {
	if (json) {
		io.out(JSON.stringify(r));
		return;
	}
	if (!r.changed) {
		io.out(
			`${r.command}: nothing to change (the draft already has these values)`,
		);
		for (const w of r.warnings) io.out(`warning: ${w}`);
		return;
	}
	for (const c of r.changes) io.out(changeLine(c));
	for (const w of r.warnings) io.out(`warning: ${w}`);
	if (r.dry_run) {
		io.out(
			`dry run: would write ${r.mode === "new" ? "a new draft" : "the draft in place (after a backup)"} ${r.target}; files: ${r.files.join(", ")}`,
		);
		return;
	}
	if (r.backup)
		io.out(
			`backup ${r.backup}${r.backup_kind === "partial" ? " (partial: only the files this edit changes, with fishcut-backup.json; to go back see capcut --help, --in-place)" : ""}`,
		);
	if (r.history)
		io.out(
			`history ${r.history.project}${r.history.started ? " (started with this edit)" : ""}; capcut undo ${r.target} goes back`,
		);
	io.out(
		`wrote ${r.target} (${r.mode === "new" ? "new draft" : "in place"}; files: ${r.files.join(", ")}; read back: ${r.verified ? "ok" : "not checked"})`,
	);
}

function runShow(args: EditArgs, io: EditIo): number {
	const [, draft, ...extra] = args.positionals;
	if (!draft || extra.length > 0)
		throw capcutFailure("usage", "capcut show takes one draft folder");
	const { root, doc, draft: folder } = openDraft(draft, args.cwd);
	const open = draftOpenState(root);
	const warnings = leftoverWarnings(root);
	const tracks = doc.tracks.map((t, index) => ({
		index,
		id: t.id,
		type: t.type,
		name: t.name ?? null,
		main: t.main ? { magnet: t.main.magnet } : null,
		segments: t.segments.map((s) => ({ id: s.id, ...segmentFacts(doc, t, s) })),
	}));
	const record =
		args.values.project === undefined
			? undefined
			: (() => {
					const project = readProject({
						project: args.values.project,
						cwd: args.cwd,
					});
					return {
						...project,
						view: projectView(project.doc, project.dir, canonicalPath(root)),
					};
				})();
	if (args.json) {
		io.out(
			JSON.stringify({
				ok: true,
				draft: root,
				name: doc.name,
				canvas: doc.canvas,
				version: folder.version,
				// null: not known (lsof gave no answer)
				open_in_capcut: open.unchecked ? null : open.open && !open.indexersOnly,
				open_reasons: open.reasons,
				tracks,
				...(record ? { project: record.view } : {}),
				warnings,
			}),
		);
		return 0;
	}
	const fps = doc.canvas.fps.num / doc.canvas.fps.den;
	io.out(
		`${doc.name || "(unnamed)"}: ${doc.canvas.width}x${doc.canvas.height} ${Number(fps.toFixed(3))}fps${open.unchecked ? " [open in CapCut: unknown]" : open.open && !open.indexersOnly ? " [open in CapCut]" : ""}`,
	);
	for (const t of tracks) {
		io.out(
			`@${t.index} ${t.id} ${t.type}${t.name ? ` "${t.name}"` : ""}${t.main ? ` main magnet=${t.main.magnet ? "on" : "off"}` : ""}`,
		);
		for (const s of t.segments)
			io.out(
				`    ${s.id} ${s.kind.padEnd(7)} at=${formatTime(s.at_us)} dur=${formatTime(s.duration_us)}${s.speed !== undefined ? ` speed=${Number(s.speed.toFixed(6))}x` : ""}${s.volume !== undefined ? ` volume=${Number(s.volume.toFixed(6))}` : ""}${s.text !== undefined ? ` text=${JSON.stringify(s.text)}` : ""}${s.name ? ` name=${JSON.stringify(s.name)}` : ""}`,
			);
	}
	if (record)
		for (const line of viewLines(record.view, record.doc, canonicalPath(root)))
			io.out(line);
	for (const w of warnings) io.out(`warning: ${w}`);
	return 0;
}
