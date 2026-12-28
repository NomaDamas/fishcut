// Production stages (glossary 제작 단계, #1609): the pure half. The stage list and the stage gates live in
// stage-rules.json; a project's stages.json holds only the state. These functions judge that state against facts
// the caller measured (file sha256, the script and draft hashes of document.json, the newest export, the video to
// publish); reading and writing files is the CLI's (`apps/cli/src/stage.ts`).
import { canonicalJson, truthy } from "../kernel/index.ts";
import rules from "./stage-rules.json" with { type: "json" };

export const STAGE_SCHEMA = rules.schema;
export const STAGE_VERSION = rules.version;
export const STAGE_STATE_FILE = rules.state_file;

export interface StageRule {
	readonly id: string;
	readonly what: string;
	readonly approval: boolean;
	/** Non-approval stages: what file proves it. `name` is the exact file name, `pattern` a regex on it. */
	readonly evidence?: { readonly name?: string; readonly pattern?: string };
	/** Approval stages: what the approval is bound to. */
	readonly binds?: "script" | "draft";
	/** Approval stages: the stage whose files the chat's approval card shows, so it must be done before the card. */
	readonly card_shows?: string;
	readonly requires: readonly string[];
}

export interface GateRule {
	/** The command name `stage check --for` takes. */
	readonly id: string;
	/** The CLI positionals that start this command (`speech synthesize`, `job speech.synthesize`). */
	readonly argv: readonly (readonly string[])[];
	readonly stages: readonly string[];
	/** The document's script must be the one this stage approved (`normalizeScriptText`). */
	readonly script_matches?: string;
	/** The newest export must be written after this stage's approval. */
	readonly export_after?: string;
	/**
	 * The draft approval stage an approval bound to one video file can satisfy here, for the file the command names
	 * (`--file`). A gate without it takes no file, and a file approval never satisfies it.
	 */
	readonly file_approval?: string;
}

export const STAGES: readonly StageRule[] = rules.stages as StageRule[];
export const GATES: readonly GateRule[] = rules.gates as GateRule[];

export const stageRule = (id: string): StageRule | undefined =>
	STAGES.find((s) => s.id === id);
export const gateRule = (id: string): GateRule | undefined =>
	GATES.find((g) => g.id === id);

export interface StageEvidence {
	/** Path relative to the project folder, `/` separated. */
	readonly path: string;
	readonly sha256: string;
}

/** One approval as it was given. */
export interface ApprovalRecord {
	readonly approved_at: string;
	/** The person's own words that approved it; empty when they pressed a button and said nothing (`via`). */
	readonly quote: string;
	/**
	 * `card`: the person pressed 「승인」 on the approval card of Fishcut's chat (#2791). Absent for an approval in words.
	 * A build from before the field reads the empty quote as an approval that does not count, so it asks again.
	 */
	readonly via?: "card";
	/** Script approval: the approved script file as it was and the hash of its lines (`normalizeScriptText`). */
	readonly script_file?: StageEvidence;
	readonly script_sha256?: string;
	/** Draft approval: `draftSha256` of the document then. */
	readonly draft_sha256?: string;
	/**
	 * Draft approval of one video file instead of the document: the sha256 of its bytes then. The path is
	 * project-relative inside the project, else the file name only.
	 */
	readonly file?: StageEvidence;
}

export interface StageRecord extends Partial<ApprovalRecord> {
	readonly status: "in_progress" | "done";
	readonly started_at?: string;
	readonly done_at?: string;
	readonly evidence?: readonly StageEvidence[];
	/** Script approval: the approved script's lines. */
	readonly script_lines?: readonly string[];
	/** Earlier approvals of this stage, oldest first; only the current one counts. */
	readonly history?: readonly ApprovalRecord[];
}

export interface StageState {
	readonly schema: string;
	readonly version: number;
	readonly stages: { readonly [id: string]: StageRecord };
}

export const emptyStageState = (): StageState => ({
	schema: STAGE_SCHEMA,
	version: STAGE_VERSION,
	stages: {},
});

export interface StageError {
	readonly code: string;
	readonly message: string;
	/** CLI arguments of the next command, without the program name. */
	readonly next?: readonly string[];
}

export type StageResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: StageError };

const fail = <T>(
	code: string,
	message: string,
	next?: readonly string[],
): StageResult<T> => ({
	ok: false,
	error: { code, message, ...(next ? { next } : {}) },
});

const done = <T>(value: T): StageResult<T> => ({ ok: true, value });

const unknownStage = <T>(id: string): StageResult<T> =>
	fail("unknown_stage", `no stage ${id}`, ["stage", "status"]);

const HEX64 = /^[0-9a-f]{64}$/;
const isText = (v: unknown): v is string => typeof v === "string";
const isVia = (v: unknown) => v === undefined || v === "card";
/** Whether an approval says how the person gave it: in their own words, or on a card and then without words. */
const isGiven = ({ quote, via }: Partial<ApprovalRecord>): boolean =>
	via === "card" ? quote === "" : !!quote?.trim();
const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

function readRecord(id: string, value: unknown): StageRecord | string {
	if (!isRecord(value)) return `stage ${id} is not an object`;
	const r = value;
	if (r.status !== "in_progress" && r.status !== "done")
		return `stage ${id} has status ${JSON.stringify(r.status)} (in_progress or done)`;
	for (const key of ["started_at", "done_at", "approved_at", "quote"] as const)
		if (r[key] !== undefined && !isText(r[key]))
			return `stage ${id}: ${key} is not text`;
	if (!isVia(r.via)) return `stage ${id}: via is not card`;
	for (const key of ["script_sha256", "draft_sha256"] as const)
		if (r[key] !== undefined && !(isText(r[key]) && HEX64.test(r[key])))
			return `stage ${id}: ${key} is not a sha256`;
	if (r.evidence !== undefined) {
		if (!Array.isArray(r.evidence))
			return `stage ${id}: evidence is not a list`;
		for (const e of r.evidence)
			if (!isEvidence(e))
				return `stage ${id}: an evidence item is not {path, sha256}`;
	}
	if (r.script_file !== undefined && !isEvidence(r.script_file))
		return `stage ${id}: script_file is not {path, sha256}`;
	if (r.file !== undefined && !isEvidence(r.file))
		return `stage ${id}: file is not {path, sha256}`;
	if (r.file !== undefined && r.draft_sha256 !== undefined)
		return `stage ${id}: an approval is bound to a file or to the document (draft_sha256), not both`;
	if (
		r.script_lines !== undefined &&
		!(Array.isArray(r.script_lines) && r.script_lines.every(isText))
	)
		return `stage ${id}: script_lines is not a list of text`;
	if (r.history !== undefined) {
		if (!Array.isArray(r.history)) return `stage ${id}: history is not a list`;
		for (const h of r.history) {
			if (!isRecord(h) || !isText(h.approved_at) || !isText(h.quote))
				return `stage ${id}: a history item is not {approved_at, quote}`;
			if (!isVia(h.via)) return `stage ${id}: a history item's via is not card`;
			if (h.file !== undefined && !isEvidence(h.file))
				return `stage ${id}: a history item's file is not {path, sha256}`;
		}
	}
	return r as unknown as StageRecord;
}

const isEvidence = (e: unknown): e is StageEvidence =>
	isRecord(e) && isText(e.path) && isText(e.sha256) && HEX64.test(e.sha256);

/**
 * Reads a stages.json text. No file (`undefined`) is the empty state; anything else that is not this schema is an
 * error, so a broken file never reads as "no stages" or as approved.
 */
export function parseStageState(
	text: string | undefined,
): StageResult<StageState> {
	if (text === undefined) return done(emptyStageState());
	const invalid = (why: string) =>
		fail<StageState>("stages_invalid", `${STAGE_STATE_FILE}${why}`);
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		return invalid(` is not JSON: ${(error as Error).message}`);
	}
	if (!isRecord(raw)) return invalid(" is not an object");
	if (raw.schema !== STAGE_SCHEMA || raw.version !== STAGE_VERSION)
		return invalid(` is not ${STAGE_SCHEMA} version ${STAGE_VERSION}`);
	if (!isRecord(raw.stages)) return invalid(": stages is not an object");
	const stages: Record<string, StageRecord> = {};
	for (const [id, value] of Object.entries(raw.stages)) {
		if (!stageRule(id)) return invalid(`: unknown stage ${id}`);
		const record = readRecord(id, value);
		if (typeof record === "string") return invalid(`: ${record}`);
		stages[id] = record;
	}
	return done({ ...emptyStageState(), stages });
}

/** File form: two-space indented, trailing newline. */
export const serializeStageState = (state: StageState): string =>
	`${JSON.stringify(state, null, 2)}\n`;

const sha256 = (text: string): string =>
	new Bun.CryptoHasher("sha256").update(text).digest("hex");

/**
 * A script as the lines a script approval compares: one sentence per line, white space at both ends of a line and
 * the line ends (\n, \r\n, \r) normalized, empty lines left out, order kept. Space inside a line is kept as it is.
 * The approved script file and the document's script lines (`documentScriptLines`) both go through it.
 */
export function normalizeScriptText(text: string): string[] {
	return text
		.split(/\r\n|\r|\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

/** The sha256 of normalized script lines. */
export const scriptLinesSha256 = (lines: readonly string[]): string =>
	sha256(canonicalJson(lines));

/**
 * The text of the document's script lines, normalized like an approved script file. Line ids, speakers and word
 * times are left out, so `script.estimate` and `speech.align` change nothing here. `null` when the document has no
 * script it can read; `[]` when it has no words yet.
 */
export function documentScriptLines(rawDocument: unknown): string[] | null {
	const lines = (rawDocument as { script?: { lines?: unknown } } | null)?.script
		?.lines;
	if (!Array.isArray(lines)) return null;
	const out: string[] = [];
	for (const line of lines) {
		const text = (line as { text?: unknown } | null)?.text;
		if (!isText(text)) return null;
		out.push(...normalizeScriptText(text));
	}
	return out;
}

/** The first line where two scripts differ (1-based), with both lines (`null` where one has no such line). */
export function firstScriptDifference(
	approved: readonly string[],
	document: readonly string[],
): { line: number; approved: string | null; document: string | null } | null {
	const n = Math.max(approved.length, document.length);
	for (let i = 0; i < n; i++)
		if (approved[i] !== document[i])
			return {
				line: i + 1,
				approved: approved[i] ?? null,
				document: document[i] ?? null,
			};
	return null;
}

/**
 * The hash a draft approval is bound to: the whole document without its notes, guides and grid (none is drawn). Any other
 * edit after the approval, also narration, alignment and subtitles, ends it. `null` when it is not an object.
 */
export function draftSha256(rawDocument: unknown): string | null {
	if (!isRecord(rawDocument)) return null;
	const { notes: _notes, guides: _guides, grid: _grid, ...rest } = rawDocument;
	return sha256(canonicalJson(rest));
}

/** What the caller measured now. Paths are project-relative. */
export interface StageFacts {
	/** sha256 of a project file, `null` when it is missing or not a file. */
	readonly fileSha256: (path: string) => string | null;
	/** `documentScriptLines` of document.json now, `null` when it cannot be read. */
	readonly scriptLines: readonly string[] | null;
	/** `draftSha256` of document.json now, `null` when it cannot be read. */
	readonly draftSha256: string | null;
	/** The newest completed MP4 in the project result folder, used by `publish upload` without `--file`. */
	readonly newestExport: ExportFile | null;
	/** The file `publish upload --file` names; left out when the command names none. */
	readonly uploadFile?: UploadFile;
}

interface ExportFile {
	readonly path: string;
	readonly mtime_ms: number;
}

/** A file as the caller found it. */
interface GivenFile {
	/** What the user gave, for messages. */
	readonly given: string;
	/** `null` when it is not a file that can be read. */
	readonly sha256: string | null;
}

export interface UploadFile extends GivenFile {
	/** The completed project export this very file is, `null` when it is none. */
	readonly export: ExportFile | null;
}

export type StageStatus = "pending" | "in_progress" | "done" | "stale";

export interface StageVerdict {
	readonly id: string;
	readonly status: StageStatus;
	/** Why it is stale, or what it holds when done. */
	readonly reason?: string;
}

const short = (hash: string | null | undefined): string =>
	hash ? hash.slice(0, 8) : "none";

const statusText = (v: StageVerdict): string =>
	`${v.status}${v.reason ? ` (${v.reason})` : ""}`;

/**
 * Why the document's script is not the approved one, `null` when it is. Only meaningful for a done script
 * approval.
 */
function scriptMismatch(record: StageRecord, facts: StageFacts): string | null {
	const approved = record.script_lines ?? [];
	const now = facts.scriptLines;
	if (now === null) return "document.json cannot be read";
	if (now.length === 0)
		return "the document has no script yet; put the approved script in with script.set";
	const d = firstScriptDifference(approved, now);
	if (!d) return null;
	return `the approved script and the document's script differ at line ${d.line}: approved ${JSON.stringify(d.approved ?? "(no line)")}, document ${JSON.stringify(d.document ?? "(no line)")}`;
}

/** One stage now: its recorded status checked against the files and the document as they are. */
export function stageVerdict(
	state: StageState,
	id: string,
	facts: StageFacts,
	seen: ReadonlySet<string> = new Set(),
): StageVerdict {
	const stale = (reason: string): StageVerdict => ({
		id,
		status: "stale",
		reason,
	});
	const holds = (reason: string): StageVerdict => ({
		id,
		status: "done",
		reason,
	});
	const rule = stageRule(id);
	if (!rule) return stale(`unknown stage ${id}`);
	const record = state.stages[id];
	if (!record) return { id, status: "pending" };
	if (record.status === "in_progress") return { id, status: "in_progress" };
	const inner = new Set(seen).add(id);
	for (const need of rule.requires) {
		if (inner.has(need)) continue;
		const v = stageVerdict(state, need, facts, inner);
		if (v.status !== "done")
			return stale(`needs ${need}, which is ${statusText(v)}`);
	}
	if (rule.approval) {
		if (!record.approved_at || !isGiven(record))
			return stale("the approval has no time or no quote");
		if (rule.binds === "draft") {
			if (record.file)
				return holds(
					`file ${short(record.file.sha256)} (${record.file.path}) approved ${record.approved_at}; counts only for publishing that file`,
				);
			if (facts.draftSha256 === null)
				return stale("document.json cannot be read");
			if (record.draft_sha256 !== facts.draftSha256)
				return stale(
					`the document changed since the approval (approved ${short(record.draft_sha256)}, now ${short(facts.draftSha256)}); show it again and approve`,
				);
			return holds(
				`document ${short(record.draft_sha256)} approved ${record.approved_at}`,
			);
		}
		if (rule.binds === "script") {
			const lines = record.script_lines;
			if (!lines || record.script_sha256 !== scriptLinesSha256(lines))
				return stale(
					"the approval record has no script lines matching its hash",
				);
			const differs = scriptMismatch(record, facts);
			return holds(
				`script ${short(record.script_sha256)} (${record.script_file?.path ?? "?"}, ${lines.length} lines) approved ${record.approved_at}${differs ? `; ${differs}` : ""}`,
			);
		}
		return holds(`approved ${record.approved_at}`);
	}
	const evidence = record.evidence ?? [];
	if (evidence.length === 0) return stale("no evidence recorded");
	for (const e of evidence) {
		const now = facts.fileSha256(e.path);
		if (now === null) return stale(`evidence ${e.path} is missing`);
		if (now !== e.sha256)
			return stale(
				`evidence ${e.path} changed (recorded ${short(e.sha256)}, now ${short(now)})`,
			);
	}
	return holds(evidence.map((e) => `${e.path} ${short(e.sha256)}`).join(", "));
}

export const stageVerdicts = (
	state: StageState,
	facts: StageFacts,
): StageVerdict[] => STAGES.map((s) => stageVerdict(state, s.id, facts));

/** A stage's `what` with `{cli}` (the CLI's name in stage-rules.json) filled by `cli`. */
export const stageWhat = (rule: StageRule, cli: string): string =>
	rule.what.replaceAll("{cli}", cli);

/**
 * The next thing to do: the first stage in list order that is not done, as a hint and CLI arguments. `cli` is the name
 * the commands in the hint go by: the CLI passes the name it was run by (#2248). This module is also in the web bundle, so it names no
 * program folder's command itself.
 */
export function nextStage(
	verdicts: readonly StageVerdict[],
	cli: string,
): { id: string; hint: string; next: readonly string[] } | null {
	const v = verdicts.find((x) => x.status !== "done");
	if (!v) return null;
	const rule = stageRule(v.id);
	if (!rule) return null;
	if (v.status === "pending" && !rule.approval)
		return {
			id: v.id,
			hint: `start ${v.id}: ${stageWhat(rule, cli)}`,
			next: ["stage", "start", v.id],
		};
	if (rule.approval)
		return {
			id: v.id,
			hint: `show the person what ${v.id} approves (${stageWhat(rule, cli)}) and record their own words`,
			next: approveArgs(rule),
		};
	return {
		id: v.id,
		hint: `finish ${v.id} (${stageWhat(rule, cli)}) and record the file`,
		next: doneArgs(rule),
	};
}

const evidenceHint = (rule: StageRule): string =>
	rule.evidence?.name ?? (rule.evidence?.pattern ? "review_<n>.md" : "<file>");

/** CLI arguments that record a stage's file, and that record a person's approval (of `video` by its bytes when given). */
const doneArgs = (rule: StageRule): string[] => [
	"stage",
	"done",
	rule.id,
	"--evidence",
	evidenceHint(rule),
];
const approveArgs = (rule: StageRule, video?: VideoFile): string[] => [
	"stage",
	"approve",
	rule.id,
	...(rule.binds === "script" ? ["--script", "<file>"] : []),
	...(rule.binds === "draft" && video ? ["--file", video.given] : []),
	"--quote",
	"<the person's words>",
];

const withStage = (
	state: StageState,
	id: string,
	record: StageRecord,
): StageState => ({
	...state,
	stages: { ...state.stages, [id]: record },
});

/** The approvals a record keeps after it changes: its history and its own approval, oldest first. */
function earlierApprovals(record: StageRecord | undefined): ApprovalRecord[] {
	const out: ApprovalRecord[] = [...(record?.history ?? [])];
	if (record?.approved_at && isGiven(record))
		out.push({
			approved_at: record.approved_at,
			quote: record.quote ?? "",
			...truthy({
				via: record.via,
				script_file: record.script_file,
				script_sha256: record.script_sha256,
				draft_sha256: record.draft_sha256,
				file: record.file,
			}),
		});
	return out;
}

/** `stage start <id>`: in progress. A done stage starts over: its evidence is dropped, an approval moves to history. */
export function startStage(
	state: StageState,
	id: string,
	now: string,
): StageResult<{ state: StageState; restarted: boolean }> {
	if (!stageRule(id)) return unknownStage(id);
	const before = state.stages[id];
	const restarted = before?.status === "done";
	const history = earlierApprovals(before);
	return done({
		state: withStage(state, id, {
			status: "in_progress",
			started_at: now,
			...(history.length ? { history } : {}),
		}),
		restarted,
	});
}

function requiresDone(
	state: StageState,
	id: string,
	needs: readonly string[],
	facts: StageFacts,
): StageResult<null> {
	for (const need of needs) {
		const v = stageVerdict(state, need, facts);
		if (v.status !== "done")
			return fail(
				"stage_requires",
				`${id} needs ${need} done first; it is ${statusText(v)}`,
				["stage", "status"],
			);
	}
	return done(null);
}

/** One evidence file as the caller found it. */
export interface EvidenceFile extends GivenFile {
	/** Project-relative path, `/` separated; `null` when the file is outside the project folder. */
	readonly path: string | null;
	/** A picture or report of a `frames` folder that has the guide lines drawn over it (`frames --guides`, #2595). */
	readonly guidesDrawn?: boolean;
}

/** `stage done <id> --evidence ...`: only for a non-approval stage, with every file present in the project. */
export function finishStage(
	state: StageState,
	id: string,
	files: readonly EvidenceFile[],
	facts: StageFacts,
	now: string,
): StageResult<StageState> {
	const rule = stageRule(id);
	if (!rule) return unknownStage(id);
	if (rule.approval)
		return fail(
			"needs_approval",
			`${id} is a person's approval; it becomes done only with stage approve and their own words`,
			["stage", "approve", id, "--quote", "<the person's words>"],
		);
	if (files.length === 0)
		return fail(
			"evidence_missing",
			`${id} needs --evidence <file>`,
			doneArgs(rule),
		);
	const evidence: StageEvidence[] = [];
	for (const f of files) {
		if (f.path === null)
			return fail(
				"evidence_outside_project",
				`${f.given} is not inside the project folder`,
			);
		if (f.sha256 === null)
			return fail("evidence_not_found", `${f.given} is not a file`);
		if (f.guidesDrawn)
			return fail(
				"evidence_guides_drawn",
				`${f.given} has the guide lines and the grid drawn over it, so it is not what the export shows: run frames without --guides and give those files`,
				["frames", "--wait"],
			);
		evidence.push({ path: f.path, sha256: f.sha256 });
	}
	const name = rule.evidence?.name;
	const pattern = rule.evidence?.pattern;
	if (name || pattern) {
		const fits = (path: string) => {
			const base = path.split("/").pop() ?? path;
			return name ? base === name : new RegExp(pattern as string).test(base);
		};
		if (!evidence.some((e) => fits(e.path)))
			return fail(
				"evidence_name",
				`${id} needs a file named ${name ?? `like ${evidenceHint(rule)} (${pattern})`}`,
			);
	}
	const required = requiresDone(state, id, rule.requires, facts);
	if (!required.ok) return required;
	return done(
		withStage(state, id, {
			status: "done",
			...truthy({ started_at: state.stages[id]?.started_at }),
			done_at: now,
			evidence,
		}),
	);
}

/** The approved script file as the caller read it (`stage approve script_approval --script <file>`). */
export interface ScriptFile extends EvidenceFile {
	readonly text: string | null;
}

/** The video to publish as the caller read it (`stage approve draft_approval --file <video>`). */
export interface VideoFile extends GivenFile {
	/** Project-relative path inside the project, else the file name only. */
	readonly path: string;
}

/** What the person pressed 「승인」 on: the hash of what the card showed (`approvalCard`). */
export interface CardAnswer {
	readonly card: string;
}

/**
 * `stage approve <id> --quote ...`: only for an approval stage. A script approval is bound to the approved script
 * file (`--script`), which may come before the document has a script; a draft approval to the document as it is
 * now, or with `--file` to the bytes of that video and not to the document. A new approval keeps the one before in
 * `history`; only the newest counts. `given` is the person's own words, or the card they pressed: then it is refused
 * unless the card would show the same now.
 */
export function approveStage(
	state: StageState,
	id: string,
	given: string | CardAnswer | undefined,
	facts: StageFacts,
	now: string,
	script?: ScriptFile,
	video?: VideoFile,
): StageResult<StageState> {
	const rule = approvalRule(id);
	if (!rule.ok) return rule;
	const card = typeof given === "object" ? given : undefined;
	const quote = typeof given === "string" ? given.trim() : "";
	if (!card && !quote)
		return fail(
			"quote_missing",
			`${id} needs the person's own words that approved it (--quote)`,
			approveArgs(rule.value, video),
		);
	const binding = approvalBinding(state, rule.value, facts, script, video);
	if (!binding.ok) return binding;
	if (card) {
		const current = approvalCard(state, id, facts, script);
		if (!current.ok) return current;
		if (current.value.sha256 !== card.card)
			return fail(
				"approval_changed",
				`what ${id} approves changed while the card waited (shown ${short(card.card)}, now ${short(current.value.sha256)}); nothing was recorded`,
			);
	}
	const before = state.stages[id];
	const earlier = earlierApprovals(before);
	return done(
		withStage(state, id, {
			status: "done",
			...truthy({ started_at: before?.started_at }),
			done_at: now,
			approved_at: now,
			quote,
			...(card ? { via: "card" as const } : {}),
			...binding.value,
			...(earlier.length ? { history: earlier } : {}),
		}),
	);
}

/** What the chat's approval card shows of a stage (#2791). */
export interface ApprovalCard {
	/**
	 * Of everything the card shows, so it says whether that is still the same: the script's lines, or the document and
	 * the files in `shows`. For a draft it is not the `draft_sha256` that is recorded, which is of the document alone.
	 */
	readonly sha256: string;
	/** The script: every line the approval would keep. */
	readonly script_lines?: readonly string[];
	/** The files of the stage in `card_shows`. */
	readonly shows?: readonly string[];
}

/**
 * The card for an approval as the project is now. Everything that would refuse the approval refuses the card, so no
 * person is asked about something that cannot be recorded. It is for the script and the document, never for one video
 * file (`--file`).
 */
export function approvalCard(
	state: StageState,
	id: string,
	facts: StageFacts,
	script?: ScriptFile,
): StageResult<ApprovalCard> {
	const rule = approvalRule(id);
	if (!rule.ok) return rule;
	const binding = approvalBinding(state, rule.value, facts, script);
	if (!binding.ok) return binding;
	const { script_sha256, script_lines, draft_sha256 } = binding.value;
	const bound = script_sha256 ?? draft_sha256 ?? "";
	const shows = rule.value.card_shows;
	if (!shows) return done({ sha256: bound, ...truthy({ script_lines }) });
	const required = requiresDone(state, id, [shows], facts);
	if (!required.ok) return required;
	const files = state.stages[shows]?.evidence ?? [];
	return done({
		// in an order of its own: the same files recorded in another order are the same check
		sha256: sha256(
			canonicalJson([
				bound,
				...files.map((e) => `${e.sha256} ${e.path}`).sort(),
			]),
		),
		...truthy({ script_lines }),
		shows: files.map((e) => e.path),
	});
}

function approvalRule(id: string): StageResult<StageRule> {
	const rule = stageRule(id);
	if (!rule) return unknownStage(id);
	if (!rule.approval)
		return fail(
			"not_an_approval_stage",
			`${id} is not a person's approval; record its file with stage done`,
			doneArgs(rule),
		);
	return done(rule);
}

/** What an approval given now is bound to, or why it cannot be given now. */
function approvalBinding(
	state: StageState,
	rule: StageRule,
	facts: StageFacts,
	script?: ScriptFile,
	video?: VideoFile,
): StageResult<Partial<StageRecord>> {
	const { id } = rule;
	if (rule.binds !== "script" && script)
		return fail("script_not_used", `--script is only for a script approval`);
	if (rule.binds !== "draft" && video)
		return fail("file_not_used", `--file is only for a draft approval`);
	const required = requiresDone(state, id, rule.requires, facts);
	if (!required.ok) return required;
	if (rule.binds === "script") {
		if (!script)
			return fail(
				"script_missing",
				`${id} needs the approved script file (--script <file>): the script the person approved, one sentence per line`,
				approveArgs(rule, video),
			);
		if (script.path === null)
			return fail(
				"script_outside_project",
				`${script.given} is not inside the project folder`,
			);
		if (script.sha256 === null || script.text === null)
			return fail("script_not_found", `${script.given} is not a file`);
		const lines = normalizeScriptText(script.text);
		if (lines.length === 0)
			return fail(
				"script_file_empty",
				`${script.given} has no script lines; write the approved script in it, one sentence per line`,
			);
		return done({
			script_file: { path: script.path, sha256: script.sha256 },
			script_lines: lines,
			script_sha256: scriptLinesSha256(lines),
		});
	}
	if (rule.binds === "draft") {
		if (video) {
			if (video.sha256 === null)
				return fail("file_not_found", `${video.given} is not a file`);
			return done({ file: { path: video.path, sha256: video.sha256 } });
		}
		if (facts.draftSha256 === null)
			return fail(
				"document_unreadable",
				"document.json cannot be read, so there is nothing to bind the approval to",
			);
		return done({ draft_sha256: facts.draftSha256 });
	}
	return done({});
}

export interface GateVerdict {
	readonly gate: string;
	readonly allowed: boolean;
	readonly stages: readonly StageVerdict[];
	/** Each reason the command is blocked. */
	readonly blocked: readonly {
		readonly stage: string;
		readonly reason: string;
	}[];
}

type Block = GateVerdict["blocked"][number];

const fileBlock = (reason: string): Block => ({ stage: "file", reason });

/** The command that approves one video file, for a reason. */
const approveFileCommand = (stage: string, given: string): string =>
	`stage approve ${stage} --file ${JSON.stringify(given)} --quote "<the person's words>"`;

/** Why the file to publish is not the one approved by its bytes, `null` when it is. */
function fileApprovalBlock(
	stage: string,
	approved: StageEvidence,
	upload: UploadFile | undefined,
): Block | null {
	const what = `${approved.path} (${short(approved.sha256)})`;
	if (!upload)
		return fileBlock(
			`${stage} is for the video file ${what}; pass --file <that video> to publish upload (job publish.upload takes no --file)`,
		);
	if (upload.sha256 === null)
		return fileBlock(`--file ${upload.given} is not a file`);
	if (upload.sha256 !== approved.sha256)
		return fileBlock(
			`--file ${upload.given} is ${short(upload.sha256)}; the approval is for another file, ${what}. Name the approved file, or show the person this one and record ${approveFileCommand(stage, upload.given)}`,
		);
	return null;
}

/**
 * Why the export a publish would send does not come after the approval, `null` when it does. With `--file` that
 * file itself must be a completed export; without it the newest export is judged.
 */
function exportBlock(
	stage: string,
	approvedAt: string | undefined,
	facts: StageFacts,
): Block | null {
	const upload = facts.uploadFile;
	const olderThan = (at: number) =>
		approvedAt !== undefined && at < Date.parse(approvedAt);
	if (!upload) {
		const file = facts.newestExport;
		if (!file)
			return {
				stage: "export",
				reason:
					"the project has no export yet (no MP4 in the result folder); for a video exported by another editor, pass it with --file",
			};
		return olderThan(file.mtime_ms)
			? {
					stage: "export",
					reason: `the newest export ${file.path} is older than the ${stage} (${approvedAt}); export again`,
				}
			: null;
	}
	if (upload.sha256 === null)
		return fileBlock(`--file ${upload.given} is not a file`);
	const approve = approveFileCommand(stage, upload.given);
	if (!upload.export)
		return fileBlock(
			`--file ${upload.given} is not one of the project's completed exports, so the document's ${stage} does not cover it; show the person that video and record ${approve}`,
		);
	return olderThan(upload.export.mtime_ms)
		? fileBlock(
				`--file ${upload.given} is older than the ${stage} (${approvedAt}); export again, or approve that file: ${approve}`,
			)
		: null;
}

/** `stage check --for <gate>`: may that command run now? */
export function checkGate(
	state: StageState,
	gate: GateRule,
	facts: StageFacts,
): GateVerdict {
	const stages = gate.stages.map((id) => stageVerdict(state, id, facts));
	const blocked: { stage: string; reason: string }[] = stages
		.filter((v) => v.status !== "done")
		.map((v) => ({
			stage: v.id,
			reason:
				v.status === "pending"
					? "not started"
					: v.status === "in_progress"
						? "in progress, not done"
						: (v.reason ?? "stale"),
		}));
	if (gate.script_matches) {
		const v = stages.find((x) => x.id === gate.script_matches);
		const record = state.stages[gate.script_matches];
		const differs =
			v?.status === "done" && record ? scriptMismatch(record, facts) : null;
		if (differs) blocked.push({ stage: "script", reason: differs });
	}
	// An approval bound to one video file counts only at the gate that names its stage, and there instead of the
	// export condition.
	for (const v of stages) {
		const approved = state.stages[v.id]?.file;
		if (v.status !== "done" || !approved || stageRule(v.id)?.binds !== "draft")
			continue;
		if (gate.file_approval !== v.id) {
			blocked.push({
				stage: v.id,
				reason: `the approval is for one video file (${approved.path}), for publishing it only; it approves no export of this document. Record the document's approval with stage approve ${v.id} (without --file)`,
			});
			continue;
		}
		const wrong = fileApprovalBlock(v.id, approved, facts.uploadFile);
		if (wrong) blocked.push(wrong);
	}
	const after = gate.export_after;
	if (after && !(gate.file_approval === after && state.stages[after]?.file)) {
		const late = exportBlock(after, state.stages[after]?.approved_at, facts);
		if (late) blocked.push(late);
	}
	return { gate: gate.id, allowed: blocked.length === 0, stages, blocked };
}

/** The gate a CLI command line starts, from its positionals (`["speech", "synthesize"]`). */
export function gateOfPositionals(
	positionals: readonly string[],
): GateRule | undefined {
	return GATES.find((g) =>
		g.argv.some(
			(shape) =>
				shape.length <= positionals.length &&
				shape.every((word, i) => positionals[i] === word),
		),
	);
}
