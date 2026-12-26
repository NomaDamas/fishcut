// `stage` command group: the production stages of one project (glossary 제작 단계, #1609). The stage list and
// gates are packages/core/project/stage-rules.json, the judging is packages/core/project/stages.ts; this file
// reads the project's files, writes its stages.json and prints. It never starts or asks the daemon: `check` only
// reads document.json, so it can run in front of the command it guards (the fishcut-stage-gates hook plugin).
//   stage status | start <id> | done <id> --evidence <file>... | approve <id> --quote "<words>" [--file <video>]
//   stage check --for <speech.synthesize|export|publish.upload>     exit 2 when blocked (publish.upload: [--file <video>])
//   stage hook                                                       a PreToolUse hook input on stdin; exit 2 blocks
// For the daemon alone, so not in the help: the chat's approval cards (#2791, apps/server/src/agent-stage-approval.ts).
//   stage card <id> [--script <file>]                                what the card shows, and its hash; writes nothing
//   stage approve <id> [--script <file>] --card <hash>               the person pressed 「승인」 on that card
import { createHash } from "node:crypto";
import {
	existsSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { parseArgs } from "node:util";
import { AGENT_SHELL_ENV } from "@fishcut/core/agent";
import { documentDuration, type VideoDocument } from "@fishcut/core/document";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { acquirePidLock, releasePidLock } from "@fishcut/core/pid-lock";
import {
	approvalCard,
	approveStage,
	checkGate,
	documentScriptLines,
	draftSha256,
	finishStage,
	GATES,
	type GateRule,
	type GateVerdict,
	gateOfPositionals,
	gateRule,
	nextStage,
	parseStageState,
	type ScriptFile,
	STAGE_STATE_FILE,
	STAGES,
	type StageError,
	type StageFacts,
	type StageState,
	type StageVerdict,
	serializeStageState,
	stageVerdicts,
	startStage,
	type UploadFile,
	type VideoFile,
} from "@fishcut/core/project";
import {
	ClientPathError,
	resolveClientPath,
} from "@fishcut/core/protocol/client-path";
import {
	latestProjectExport,
	projectExports,
} from "@fishcut/core/protocol/output-folder";
import { CLI, cliCommand, failure } from "./client.ts";
import { fileInProject } from "./import-export.ts";

const DOCUMENT_FILE = "document.json";
/** Exit code of `check` and `hook` when the command is blocked (a PreToolUse hook passes it on as is). */
export const STAGE_BLOCKED = 2;

const ids = STAGES.map((s) => s.id).join("|");
const gates = GATES.map((g) => g.id).join("|");

export const STAGE_USAGE = `  stage status                   the production stages of the project (glossary 제작 단계; list in
                                 packages/core/project/stage-rules.json, state in <project>/${STAGE_STATE_FILE}): each
                                 stage as pending, in_progress, done or stale (its file or the approved script or draft
                                 changed) and the next thing to do. Never starts the daemon
  stage start <id>               mark a stage in progress (a done one starts over). <id>: ${ids}
  stage done <id> --evidence <file> [--evidence <file>...]
                                 a stage that is not a person's approval is done with its file (path relative to the
                                 project folder, inside it), recorded with its sha256
  stage approve script_approval --script <file> --quote "<the person's words>"
                                 record the person's approval of the script in <file> (one sentence per line, inside the
                                 project) with their own words. Its lines are kept (white space at the line ends and the
                                 line ends normalized, order kept); speech.synthesize then needs the document's script
                                 to be the same lines. Approving again keeps the earlier approval in the history; only
                                 the newest counts
  stage approve draft_approval --quote "<the person's words>"
                                 record the person's approval of the edit draft as the document is now (notes left out),
                                 right before export; any later edit makes it stale
  stage approve draft_approval --file <video> --quote "<the person's words>"
                                 instead, record the person's approval of one video exported by another editor, bound to
                                 the bytes of the file they name (read like publish --file: a file in the project, else
                                 from the current folder). It counts only for publishing that file, never for export
  stage check --for <${gates}> [--file <video>]
                                 may that command run now? Reads the project files only. Exit 0 allowed, 2 blocked
                                 (with each reason), 1 any other error. The fishcut-stage-gates plugin runs it.
                                 --file (publish.upload only) is the file publish upload --file would name: after a file
                                 approval it must have the approved bytes (give the path the person approved, not the
                                 copy publish review made); after a document approval it must be a completed export of
                                 the project written after the approval
  stage hook                     read a Claude Code PreToolUse hook input on stdin: a Bash command that runs a gated
                                 command is checked as above (with the --file written in a publish upload; with no
                                 --file, a --params that is not a JSON object written out in the command, or has a
                                 file or result_file, is blocked: give the file with --file), a Write or
                                 Edit of a project's ${STAGE_STATE_FILE} is refused. Exit 2 blocks (the reason on
                                 stderr), 0 lets it run`;

const STAGE_OPTIONS = {
	json: { type: "boolean" },
	project: { type: "string" },
	evidence: { type: "string", multiple: true },
	quote: { type: "string" },
	card: { type: "string" },
	script: { type: "string" },
	file: { type: "string" },
	for: { type: "string" },
	help: { type: "boolean", short: "h" },
} as const;

export interface StageIo {
	out(text: string): void;
	err(text: string): void;
	stdin(): Promise<string>;
	cwd: string;
}

export function isStageArgv(argv: readonly string[]): boolean {
	const { positionals } = parseArgs({
		args: [...argv],
		options: STAGE_OPTIONS,
		allowPositionals: true,
		strict: false,
	});
	return positionals[0] === "stage";
}

const home = () => process.env.HOME || homedir();

function projectOf(io: StageIo, given: string | undefined): string {
	let dir: string;
	try {
		dir = given
			? resolveClientPath(given, { home: home(), cwd: io.cwd })
			: io.cwd;
	} catch (error) {
		if (error instanceof ClientPathError)
			throw failure("path_not_absolute", error.message, { next: ["--help"] });
		throw error;
	}
	if (!existsSync(join(dir, DOCUMENT_FILE)))
		throw failure(
			"not_a_project",
			`${dir} has no ${DOCUMENT_FILE}; give the project with --project <folder>`,
			{ next: ["stage", "status", "--project", "<folder>"] },
		);
	return dir;
}

const sha256OfFile = (path: string): string | null =>
	statSync(path, { throwIfNoEntry: false })?.isFile()
		? sha256FileSync(path)
		: null;

/**
 * Whether `path` is the report, the sheet or a picture of a `frames --guides` folder (#2595): the `frames.json` beside
 * it says `guides_drawn` and names it. A file that is not one of them, in that folder or elsewhere, is not.
 */
function hasDrawnGuides(path: string): boolean {
	try {
		const file = realpathSync(path);
		const report = JSON.parse(
			readFileSync(join(dirname(file), "frames.json"), "utf8"),
		) as {
			guides_drawn?: unknown;
			sheet?: { file?: unknown } | null;
			frames?: { file?: unknown }[];
		};
		const name = basename(file);
		return (
			report.guides_drawn === true &&
			(name === "frames.json" ||
				name === report.sheet?.file ||
				(report.frames ?? []).some((f) => f.file === name))
		);
	} catch {
		return false;
	}
}

function readDocument(project: string): unknown {
	try {
		return JSON.parse(readFileSync(join(project, DOCUMENT_FILE), "utf8"));
	} catch {
		return null;
	}
}

/** A `--file` value and the folder its command runs in. */
export interface NamedFile {
	readonly given: string;
	readonly cwd: string;
}

/**
 * The video `--file` names, found as `publish --file` finds it (the project's file first, else from `cwd` with `~`
 * expanded) and hashed where it is: nothing is imported, copied or rewritten. `found` is `null` when it is not a
 * file that can be read, so a bad path blocks and never throws past the hook.
 */
function namedVideo(
	project: string,
	file: NamedFile,
): {
	found: { path: string; sha256: string } | null;
	/** The path the person named, absolute. */
	named: string;
} {
	let named = file.given;
	try {
		named =
			fileInProject(realpathSync(project), file.given) ??
			resolveClientPath(file.given, { home: home(), cwd: file.cwd });
		const path = realpathSync(named);
		const sha256 = sha256OfFile(path);
		return { found: sha256 === null ? null : { path, sha256 }, named };
	} catch {
		return { found: null, named };
	}
}

/** The file to publish, and which completed export of the project it is, if any. */
function uploadFile(project: string, file: NamedFile): UploadFile {
	const { found } = namedVideo(project, file);
	if (!found) return { given: file.given, sha256: null, export: null };
	// the same file on disk, however its path is written (links, the case of a name)
	const identity = (path: string) => {
		const st = statSync(path, { throwIfNoEntry: false });
		return st ? `${st.dev}:${st.ino}` : null;
	};
	const wanted = identity(found.path);
	return {
		given: file.given,
		sha256: found.sha256,
		export:
			projectExports(project).find((e) => identity(e.path) === wanted) ?? null,
	};
}

/** The video `stage approve --file` binds: its bytes now, and a path that never names the home folder. */
function videoFile(project: string, file: NamedFile): VideoFile {
	const { found, named } = namedVideo(project, file);
	const inside = found && insideProject(realpathSync(project), found.path);
	return {
		given: file.given,
		path: inside || basename(named),
		sha256: found?.sha256 ?? null,
	};
}

function factsOf(
	project: string,
	file?: NamedFile,
	doc = readDocument(project),
): StageFacts {
	return {
		fileSha256: (path) => sha256OfFile(resolve(project, path)),
		scriptLines: doc === null ? null : documentScriptLines(doc),
		draftSha256: doc === null ? null : draftSha256(doc),
		newestExport: latestProjectExport(project),
		...(file ? { uploadFile: uploadFile(project, file) } : {}),
	};
}

function readState(project: string): StageState {
	const file = join(project, STAGE_STATE_FILE);
	const text = existsSync(file) ? readFileSync(file, "utf8") : undefined;
	const parsed = parseStageState(text);
	if (!parsed.ok) throw stageFailure(parsed.error);
	return parsed.value;
}

/** A gate against the project's stages.json. A broken file blocks: it never reads as "no stages". */
function gateVerdict(
	project: string,
	gate: GateRule,
	upload?: NamedFile,
): GateVerdict {
	const file = join(project, STAGE_STATE_FILE);
	const parsed = parseStageState(
		existsSync(file) ? readFileSync(file, "utf8") : undefined,
	);
	if (parsed.ok) return checkGate(parsed.value, gate, factsOf(project, upload));
	return {
		gate: gate.id,
		allowed: false,
		stages: [],
		blocked: [{ stage: STAGE_STATE_FILE, reason: parsed.error.message }],
	};
}

/** Serialize all changes to one project's stages, including the state used to check prerequisites. */
async function withStageWrite(
	project: string,
	change: (state: StageState) => number,
): Promise<number> {
	const lock = join(project, ".fishcut", "stages.lock");
	const deadline = Date.now() + 10_000;
	while (acquirePidLock(lock, false) !== undefined) {
		if (Date.now() >= deadline)
			throw failure(
				"stage_busy",
				"another CLI is updating this project's stages; retry the command",
				{
					retryable: true,
				},
			);
		await Bun.sleep(25);
	}
	try {
		return change(readState(project));
	} finally {
		releasePidLock(lock);
	}
}

/** Written whole to a temporary name, then renamed over the old file: a reader never sees half a file. */
function writeState(project: string, state: StageState): void {
	const file = join(project, STAGE_STATE_FILE);
	const tmp = `${file}.tmp-${process.pid}`;
	writeFileSync(tmp, serializeStageState(state));
	renameSync(tmp, file);
}

const stageFailure = (e: StageError) =>
	failure(e.code, e.message, e.next ? { next: e.next } : {});

/** The approved script file `--script` names, read once: its hash and its lines are of the same bytes. */
function scriptFile(project: string, given: string): ScriptFile {
	const full = resolve(project, given);
	const bytes = statSync(full, { throwIfNoEntry: false })?.isFile()
		? readFileSync(full)
		: null;
	return {
		given,
		path: insideProject(project, full),
		sha256: bytes && createHash("sha256").update(bytes).digest("hex"),
		text: bytes?.toString("utf8") ?? null,
	};
}

/** The video as the draft card names it. `null` when the document has no name or no length that can be read. */
function shownVideo(
	doc: unknown,
): { name: string; duration_us: number } | null {
	try {
		const { name } = doc as VideoDocument;
		const duration_us = documentDuration(doc as VideoDocument);
		return typeof name === "string" && Number.isFinite(duration_us)
			? { name, duration_us }
			: null;
	} catch {
		return null;
	}
}

/** A project-relative `/` path for a file inside the project, `null` outside it. */
function insideProject(project: string, file: string): string | null {
	const rel = relative(project, file);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
	return rel.split(sep).join("/");
}

const shell = (args: readonly string[]): string =>
	cliCommand(args).next_command;

function verdictLine(v: StageVerdict): string {
	return `  ${v.id.padEnd(22)} ${v.status.padEnd(12)}${v.reason ? ` ${v.reason}` : ""}`;
}

function gateText(project: string, v: GateVerdict): string {
	if (v.allowed)
		return [
			`allowed ${v.gate} (project ${project})`,
			...v.stages.map(verdictLine),
		].join("\n");
	return [
		`blocked ${v.gate} (project ${project})`,
		...v.blocked.map((b) => `  ${b.stage.padEnd(22)} ${b.reason}`),
		`next: ${shell(["stage", "status", "--project", project])}`,
	].join("\n");
}

/** The message a hook shows the agent when it blocks a command. */
function blockedMessage(project: string, v: GateVerdict): string {
	return [
		`fishcut stage gate: ${v.gate} is blocked for project ${project}`,
		...v.blocked.map((b) => `  ${b.stage}: ${b.reason}`),
		`Finish those stages first (${shell(["stage", "status", "--project", project])}). A person's approval is recorded only with their own words: stage approve <id> --quote "<their words>" (script_approval also takes --script <the approved script file>; draft_approval takes --file <video> for a video exported by another editor). Do not edit ${STAGE_STATE_FILE} by hand.`,
	].join("\n");
}

export interface StageRunOptions {
	/** The main CLI's options that take no value, to read a gated command line (`stage hook`). */
	readonly booleanFlags: ReadonlySet<string>;
}

/** Parses a whole `stage ...` command line (its flags are this group's own) and runs it. */
export async function runStageArgv(
	argv: readonly string[],
	io: StageIo,
	options: StageRunOptions,
): Promise<number> {
	const { values, positionals } = parseArgs({
		args: [...argv],
		options: STAGE_OPTIONS,
		allowPositionals: true,
	});
	const json = values.json === true;
	const [, sub, id] = positionals;
	const emit = (value: unknown, human: string, code = 0): number => {
		io.out(json ? JSON.stringify(value) : human);
		return code;
	};
	if (values.help || !sub) {
		io.out(STAGE_USAGE);
		return sub || values.help ? 0 : 2;
	}
	if (sub === "hook") return runHook(io, options.booleanFlags);
	if (values.file !== undefined && sub !== "check" && sub !== "approve")
		throw failure("usage", `--file is not an option of stage ${sub}`, {
			next: ["stage", "--help"],
		});
	const upload =
		values.file === undefined ? undefined : { given: values.file, cwd: io.cwd };
	const project = projectOf(io, values.project);

	if (sub === "status") {
		const state = readState(project);
		const verdicts = stageVerdicts(state, factsOf(project));
		const found = nextStage(verdicts, CLI);
		const next = found && {
			...found,
			next: values.project ? [...found.next, "--project", project] : found.next,
		};
		return emit(
			{
				ok: true,
				project,
				stages: verdicts,
				next: next
					? { stage: next.id, hint: next.hint, ...cliCommand(next.next) }
					: null,
			},
			[
				`stages of ${project}`,
				...verdicts.map(verdictLine),
				next
					? `next: ${next.hint}\n  ${shell(next.next)}`
					: "every stage is done",
			].join("\n"),
		);
	}
	if (sub === "check") {
		const gate = values.for ? gateRule(values.for) : undefined;
		if (!gate)
			throw failure(
				"usage",
				`stage check needs --for ${gates}${values.for ? ` (not ${values.for})` : ""}`,
				{ next: ["stage", "--help"] },
			);
		if (upload && !gate.file_approval)
			throw failure(
				"usage",
				`--file is only for stage check --for ${GATES.filter(
					(g) => g.file_approval,
				)
					.map((g) => g.id)
					.join("|")} (not ${gate.id})`,
				{ next: ["stage", "--help"] },
			);
		const verdict = gateVerdict(project, gate, upload);
		return emit(
			{ ok: true, project, ...verdict },
			gateText(project, verdict),
			verdict.allowed ? 0 : STAGE_BLOCKED,
		);
	}
	if (!id)
		throw failure("usage", `stage ${sub} needs a stage id (${ids})`, {
			next: ["stage", "status"],
		});
	const script = () =>
		values.script === undefined
			? undefined
			: scriptFile(project, values.script);
	if (sub === "card") {
		// one read of the document: the hash is of the video that is named
		const doc = readDocument(project);
		const card = approvalCard(
			readState(project),
			id,
			factsOf(project, undefined, doc),
			script(),
		);
		if (!card.ok) throw stageFailure(card.error);
		const video = card.value.script_lines ? undefined : shownVideo(doc);
		if (video === null)
			throw failure(
				"document_unreadable",
				"document.json has no name or no length that can be shown",
			);
		return emit(
			{ ok: true, project, stage: id, ...card.value, ...(video ?? {}) },
			`${id} ${card.value.sha256}`,
		);
	}
	if (sub !== "start" && sub !== "done" && sub !== "approve")
		throw failure("usage", `stage: unknown subcommand "${sub}"`, {
			next: ["stage", "--help"],
		});
	// Stops an accident, not a program that means to: the agent's shell can also write the file itself (#2572).
	if (sub === "approve" && process.env[AGENT_SHELL_ENV])
		throw upload
			? failure(
					"agent_shell_refused",
					"The approval of a video file records a person's own words, so it cannot be recorded from the agent's shell. Do not run the next command yourself: show it to the user, who runs it in their own terminal if they approve.",
					{
						next: [
							...["stage", "approve", id, "--project", project],
							...["--file", namedVideo(project, upload).named],
							...["--quote", values.quote ?? ""],
						],
					},
				)
			: failure(
					"agent_shell_refused",
					`An approval is the user's own answer, so it cannot be recorded from the agent's shell. Call the fishcut_cli tool with argv ${JSON.stringify(["stage", "approve", id, ...(id === "script_approval" ? ["--script", "script.txt"] : [])])}, without --quote: Fishcut shows the user a card and the tool waits for their answer.`,
				);
	if (
		values.card !== undefined &&
		(upload ||
			values.quote !== undefined ||
			!/^[0-9a-f]{64}$/.test(values.card))
	)
		throw failure(
			"usage",
			"--card takes the hash of the card that was shown, no --quote and no --file",
			{ next: ["stage", "--help"] },
		);
	return withStageWrite(project, (state) => {
		const now = new Date().toISOString();
		if (sub === "start") {
			const r = startStage(state, id, now);
			if (!r.ok) throw stageFailure(r.error);
			writeState(project, r.value.state);
			return emit(
				{ ok: true, project, stage: id, restarted: r.value.restarted },
				`${id} in progress${r.value.restarted ? " (started over: its done record was dropped)" : ""}`,
			);
		}
		if (sub === "done") {
			const files = (values.evidence ?? []).map((given) => {
				const full = resolve(project, given);
				return {
					given,
					path: insideProject(project, full),
					sha256: sha256OfFile(full),
					guidesDrawn: hasDrawnGuides(full),
				};
			});
			const r = finishStage(state, id, files, factsOf(project), now);
			if (!r.ok) throw stageFailure(r.error);
			writeState(project, r.value);
			const record = r.value.stages[id];
			return emit(
				{ ok: true, project, stage: id, record },
				`${id} done: ${(record?.evidence ?? []).map((e) => `${e.path} ${e.sha256.slice(0, 8)}`).join(", ")}`,
			);
		}
		const r = approveStage(
			state,
			id,
			values.card === undefined ? values.quote : { card: values.card },
			factsOf(project),
			now,
			script(),
			upload && videoFile(project, upload),
		);
		if (!r.ok) throw stageFailure(r.error);
		writeState(project, r.value);
		const record = r.value.stages[id];
		const bound =
			record?.script_sha256 ?? record?.draft_sha256 ?? record?.file?.sha256;
		return emit(
			{ ok: true, project, stage: id, record },
			`${id} approved${bound ? ` (bound to ${record?.file ? `the file ${record.file.path} ` : ""}${bound.slice(0, 8)})` : ""}: ${record?.via ? "on the approval card" : `"${record?.quote ?? ""}"`}`,
		);
	});
}

// ---- the hook input

/** One gated command found in a shell command line, with the project it would act on. */
export interface GatedCall {
	readonly gate: string;
	readonly project: string;
	/** The `--file` of a `publish upload`, as written, and the folder it runs in. */
	readonly file?: NamedFile;
	/** `file` or `result_file` when the `--params` JSON picks the video to send and no `--file` does (#1905). */
	readonly paramsFile?: string;
	/** The `--params` text, when no `--file` does and the hook cannot read it as the JSON object the CLI will get:
	 * not JSON, not an object, or a word the shell changes (`"$P"`, `$(...)`). An empty one is no params. */
	readonly paramsUnread?: string;
}

/** The keys of a publish job's params that pick the video to send. */
const PARAMS_FILE_KEYS = ["file", "result_file"];

/**
 * What a `--params` text picks: the key of its JSON object that names the video, or the text itself when it cannot be
 * read as that object (fail closed: the CLI gets what the shell makes of the words, so `--params "$P"` may be any
 * JSON). `unsure` is a word the shell may change. An empty text is no params, as the CLI reads it.
 */
function readParams(
	text: string | undefined,
	unsure: boolean,
): { key?: string; unread?: string } {
	if (!text) return {};
	let params: unknown;
	try {
		params = JSON.parse(text);
	} catch {
		return { unread: text };
	}
	if (
		unsure ||
		typeof params !== "object" ||
		params === null ||
		Array.isArray(params)
	)
		return { unread: text };
	const key = PARAMS_FILE_KEYS.find((k) => Object.hasOwn(params as object, k));
	return key ? { key } : {};
}

/**
 * Splits a shell command line into simple commands of words. Quotes and backslashes are honoured; `$(...)`,
 * backticks, here-documents and `bash -c` strings are not looked into. `unsure` gets each word the shell may pass on
 * as another text than the one read here: a `$` or backtick outside single quotes, a backslash in double quotes
 * before any character but `"`, `\`, `$` and a backtick (the shell keeps it, this reading drops it), and outside
 * quotes a glob or brace character (`*?[]{},`) or a `~` that starts the word or follows `=`.
 */
export function shellCommands(text: string, unsure?: Set<string>): string[][] {
	const commands: string[][] = [];
	let words: string[] = [];
	let word = "";
	let inWord = false;
	let doubt = false;
	const endWord = () => {
		if (inWord) {
			words.push(word);
			if (doubt) unsure?.add(word);
		}
		word = "";
		inWord = false;
		doubt = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) commands.push(words);
		words = [];
	};
	for (let i = 0; i < text.length; i++) {
		const c = text[i] as string;
		if (c === "\\") {
			const n = text[i + 1];
			i++;
			if (n === "\n" || n === undefined) continue;
			word += n;
			inWord = true;
		} else if (c === "'") {
			const end = text.indexOf("'", i + 1);
			const stop = end === -1 ? text.length : end;
			word += text.slice(i + 1, stop);
			inWord = true;
			i = stop;
		} else if (c === '"') {
			i++;
			while (i < text.length && text[i] !== '"') {
				if (text[i] === "\\" && i + 1 < text.length) {
					i++;
					if (!'"\\$`'.includes(text[i] as string)) doubt = true;
				} else if (text[i] === "$" || text[i] === "`") doubt = true;
				word += text[i];
				i++;
			}
			inWord = true;
		} else if (
			c === ";" ||
			c === "&" ||
			c === "|" ||
			c === "\n" ||
			c === "(" ||
			c === ")"
		) {
			endCommand();
		} else if (c === " " || c === "\t") {
			endWord();
		} else {
			// outside quotes the shell also expands `*?[]` (a file name replaces the word), `{a,b}` and a leading `~`
			if (
				"$`*?[]{},".includes(c) ||
				(c === "~" && (word === "" || word.endsWith("=")))
			)
				doubt = true;
			word += c;
			inWord = true;
		}
	}
	endCommand();
	return commands;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(["env", "time", "nohup", "exec", "command"]);
/** Shell words that can come before a command in a list (`for ...; do ./fishcut export; done`). */
const KEYWORDS = new Set(["then", "do", "else", "elif", "!", "{", "}"]);

function expandHome(path: string): string {
	if (path === "~") return home();
	if (path.startsWith("~/")) return join(home(), path.slice(2));
	return path;
}

/**
 * The fishcut arguments of one simple command, or `null` when it does not run fishcut's CLI: `./fishcut`,
 * `bun apps/cli/main.ts`, or the skill entry `fishcut.py run --repo R -- <args>` (which runs in R).
 */
function fishcutArgs(
	words: readonly string[],
): { args: string[]; dir?: string } | null {
	let i = 0;
	while (i < words.length) {
		const w = words[i] as string;
		if (ASSIGNMENT.test(w) || KEYWORDS.has(w)) i++;
		else if (WRAPPERS.has(w)) {
			i++;
			while (i < words.length && (words[i] as string).startsWith("-")) i++;
		} else break;
	}
	const program = words[i];
	if (program === undefined) return null;
	if (basename(program) === "fishcut") return { args: words.slice(i + 1) };
	const at = (re: RegExp) => words.findIndex((w, j) => j >= i && re.test(w));
	const main = at(/(?:^|\/)apps\/cli\/main\.ts$/);
	if (basename(program) === "bun" && main !== -1)
		return { args: words.slice(main + 1) };
	const skill = at(/(?:^|\/)fishcut\.py$/);
	if (skill !== -1 && words[skill + 1] === "run") {
		const rest = words.slice(skill + 2);
		const dash = rest.indexOf("--");
		const repoAt = rest.indexOf("--repo");
		const repo =
			repoAt !== -1 && (dash === -1 || repoAt < dash)
				? rest[repoAt + 1]
				: rest.find((w) => w.startsWith("--repo="))?.slice(7);
		return {
			args: dash === -1 ? [] : rest.slice(dash + 1),
			...(repo ? { dir: repo } : {}),
		};
	}
	return null;
}

/**
 * Every gated command a shell command line runs (`./fishcut export`, `fishcut --project P job export.render`,
 * `cd P && ./fishcut speech synthesize`), each with the project it acts on: `--project` or the folder it runs in.
 */
export function gatedCalls(
	command: string,
	cwd: string,
	booleanFlags: ReadonlySet<string>,
): GatedCall[] {
	const out: GatedCall[] = [];
	let dir = cwd;
	const unsure = new Set<string>();
	for (const words of shellCommands(command, unsure)) {
		if (words[0] === "cd") {
			const to = words[1];
			dir = to === undefined ? home() : resolve(dir, expandHome(to));
			continue;
		}
		const found = fishcutArgs(words);
		if (!found) continue;
		const { args } = found;
		const runsIn = found.dir ? resolve(dir, expandHome(found.dir)) : dir;
		const positionals: string[] = [];
		let project: string | undefined;
		let file: string | undefined;
		let params: string | undefined;
		let paramsUnsure = false;
		for (let i = 0; i < args.length; i++) {
			const a = args[i] as string;
			if (a === "--") {
				positionals.push(...args.slice(i + 1));
				break;
			}
			if (a.startsWith("--")) {
				const eq = a.indexOf("=");
				const name = a.slice(2, eq === -1 ? undefined : eq);
				const value =
					eq !== -1
						? a.slice(eq + 1)
						: booleanFlags.has(name)
							? undefined
							: args[++i];
				if (name === "project" && value !== undefined) project = value;
				if (name === "file" && value !== undefined) file = value;
				if (name === "params" && value !== undefined) {
					params = value;
					paramsUnsure = unsure.has(eq === -1 ? value : a);
				}
			} else if (a.startsWith("-") && a.length > 1) {
				// short flags (-h) take no value
			} else positionals.push(a);
		}
		const gate = gateOfPositionals(positionals);
		const help = args.includes("--help") || args.includes("-h");
		// `publish upload` reads --file (an empty one as none); `job` ignores it and sends --params
		const named =
			gate?.file_approval && positionals[0] !== "job" ? file : undefined;
		// with no --file the video is the one --params picks (`publish upload` drops that when --file is given)
		const picked =
			gate?.file_approval && !named
				? readParams(params, paramsUnsure)
				: undefined;
		if (gate && !help)
			out.push({
				gate: gate.id,
				project: project ? resolve(runsIn, expandHome(project)) : runsIn,
				...(named ? { file: { given: named, cwd: runsIn } } : {}),
				...(picked?.key ? { paramsFile: picked.key } : {}),
				...(picked?.unread ? { paramsUnread: picked.unread } : {}),
			});
	}
	return out;
}

const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

async function runHook(
	io: StageIo,
	booleanFlags: ReadonlySet<string>,
): Promise<number> {
	let input: {
		tool_name?: unknown;
		tool_input?: Record<string, unknown>;
		cwd?: unknown;
	};
	try {
		const parsed: unknown = JSON.parse(await io.stdin());
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
			throw new Error("hook input must be a JSON object");
		input = parsed as typeof input;
	} catch (error) {
		io.err(
			`fishcut stage gate: could not read hook input (${error instanceof Error ? error.message : String(error)}); refusing the guarded command`,
		);
		return STAGE_BLOCKED;
	}
	const tool = input?.tool_name;
	const ti = input?.tool_input ?? {};
	const cwd = typeof input?.cwd === "string" ? input.cwd : io.cwd;
	if (typeof tool === "string" && EDIT_TOOLS.has(tool)) {
		const path = ti.file_path ?? ti.notebook_path;
		if (typeof path !== "string") return 0;
		const full = resolve(cwd, path);
		if (
			basename(full) === STAGE_STATE_FILE &&
			existsSync(join(dirname(full), DOCUMENT_FILE))
		) {
			io.err(
				`fishcut stage gate: ${full} is the project's stage state; ${tool} may not change it. Use ${shell(["stage", "status", "--project", dirname(full)])} and stage start, done or approve.`,
			);
			return STAGE_BLOCKED;
		}
		return 0;
	}
	if (tool !== "Bash" || typeof ti.command !== "string") return 0;
	const messages: string[] = [];
	for (const call of gatedCalls(ti.command, cwd, booleanFlags)) {
		if (!existsSync(join(call.project, DOCUMENT_FILE))) {
			io.err(
				`fishcut stage gate: ${call.gate} not checked, ${call.project} has no ${DOCUMENT_FILE}`,
			);
			continue;
		}
		const gate = gateRule(call.gate);
		if (!gate) continue;
		const verdict = gateVerdict(call.project, gate, call.file);
		if (!verdict.allowed) messages.push(blockedMessage(call.project, verdict));
		const unread = call.paramsUnread ?? "";
		const why = call.paramsFile
			? `--params ${call.paramsFile} picks the video to send, and the gate cannot tell which video that is. Give the file`
			: call.paramsUnread !== undefined
				? `--params ${JSON.stringify(unread.length > 60 ? `${unread.slice(0, 60)}...` : unread)} is not a JSON object written out in the command, so the gate cannot tell whether it picks the video to send. Write --params as a JSON object without file or result_file (no shell variable or substitution), or give the file`
				: undefined;
		if (why)
			messages.push(
				[
					`fishcut stage gate: ${call.gate} is blocked for project ${call.project}`,
					`  file: ${why} with --file <video> (publish upload <channel> --file <video>; job publish.upload takes no --file)`,
				].join("\n"),
			);
	}
	if (messages.length === 0) return 0;
	io.err(messages.join("\n"));
	return STAGE_BLOCKED;
}

/**
 * Enforce a production stage gate directly in front of a CLI command (`speech synthesize`, `export`,
 * `publish upload`, or their `job` equivalents). Never starts or talks to the daemon.
 * Returns `STAGE_BLOCKED` (2) after printing the block reasons when blocked, or `null` when allowed
 * (or when `project` has no `document.json`, letting the command's own project error run).
 */
export function enforceStageGate(
	project: string,
	gate: GateRule,
	io: Pick<StageIo, "out" | "err" | "cwd">,
	options: {
		readonly json: boolean;
		readonly isJob: boolean;
		readonly file?: string;
		readonly params?: string;
	},
): number | null {
	if (!existsSync(join(project, DOCUMENT_FILE))) return null;
	// `publish upload` reads --file (an empty one as none); `job` ignores --file and sends --params
	const named =
		gate.file_approval && !options.isJob && options.file
			? { given: options.file, cwd: io.cwd }
			: undefined;
	const verdict = gateVerdict(project, gate, named);
	const blocked = [...verdict.blocked];
	if (gate.file_approval && !named && options.params) {
		const picked = readParams(options.params, false);
		if (picked.key)
			blocked.push({
				stage: "file",
				reason: `--params ${picked.key} picks the video to send, and the gate cannot tell which video that is. Give the file with --file <video> (publish upload <channel> --file <video>; job publish.upload takes no --file)`,
			});
	}
	if (blocked.length === 0) return null;
	const finalVerdict: GateVerdict = {
		...verdict,
		allowed: false,
		blocked,
	};
	if (options.json) {
		const next = cliCommand(["stage", "status", "--project", project]);
		io.out(
			JSON.stringify({
				ok: false,
				error: {
					code: "stage_blocked",
					message: `blocked ${finalVerdict.gate} (project ${project})`,
					retryable: false,
					...next,
					details: { project, ...finalVerdict },
				},
			}),
		);
	} else {
		io.err(gateText(project, finalVerdict));
	}
	return STAGE_BLOCKED;
}
