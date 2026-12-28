// The text side of a 레퍼런스 템플릿 (glossary, #2540): the 판단 칸 an agent writes, and the rule that they do not
// repeat the reference's words. SKILL.md and the style later become instructions to an agent, so this is also where
// text from outside stops: the 분석 기록 is a third party's video, and a 판단 칸 is checked before it enters a file.
// Pure: no files, processes or documents.
import { hasHidden, stripUnseen } from "../kernel/index.ts";
import { SHARED_VOICE_PRESETS } from "../providers/speech/voice-presets.ts";
import {
	isStepDevice,
	isStepRole,
	STEP_DEVICES,
	STEP_ROLES,
} from "./structure-vocabulary.ts";

/** 판단 칸: what a person or an agent decides after looking at the reference. Every text is one plain line. */
export interface TemplateJudgement {
	/** The name shown for the template (the skill's `name` is separate: it is the folder). */
	readonly label: string;
	/** The content rule of the template in one sentence. */
	readonly summary: string;
	/** 카드 문구: the one line a template card shows. */
	readonly card_summary: string;
	/** Language the videos of this template are spoken in; absent = the base style's. */
	readonly language?: string;
	/** 구성 단계 in order; `role` and `devices` are ids of structure-vocabulary.json. */
	readonly structure: readonly {
		readonly role: string;
		readonly devices?: readonly string[];
		readonly label: string;
		readonly rule: string;
	}[];
	readonly tone: readonly string[];
	/** What to show for which line. */
	readonly assets?: readonly {
		readonly use: string;
		readonly prefer: string;
	}[];
}

/** Longest text of each 판단 칸 (code points) and most items of each list. */
export const JUDGEMENT_LIMITS = {
	label: 30,
	summary: 200,
	card_summary: 30,
	step_label: 40,
	step_rule: 300,
	tone: 200,
	asset_use: 60,
	asset_prefer: 200,
	steps: 12,
	tones: 10,
	assets: 10,
} as const;

/**
 * When a 판단 칸 repeats the reference: `words` words in a row, `chars` letters and digits in a row (spaces and marks
 * do not count), `dense_chars` in a row when all of them are Hangul, kana or Han (each carries about a word's worth),
 * or a whole caption or speech line of at least `line_chars` that holds two words or is dense script.
 */
export const REFERENCE_WORD_RUN = {
	words: 4,
	chars: 16,
	dense_chars: 8,
	line_chars: 6,
} as const;

/** A refusal the caller can show: `field` names the input that was not accepted. */
export class ReferenceTemplateError extends Error {
	readonly field: string;
	constructor(field: string, reason: string) {
		super(`${field}: ${reason}`);
		this.name = "ReferenceTemplateError";
		this.field = field;
	}
}

// what would turn a value into Markdown or HTML structure where it is written into SKILL.md
const MARKUP = /[`<>[\]|]/u;
const LEADING_MARKUP = /^(?:#|>|---|===|~~~|[-*+]\s)/u;
const LINK = /:\/\/|www\./iu;

function line(value: unknown, field: string, max: number): string {
	if (typeof value !== "string")
		throw new ReferenceTemplateError(field, "must be a text");
	const text = value.normalize("NFC").trim();
	if (text === "") throw new ReferenceTemplateError(field, "must not be empty");
	if (hasHidden(text))
		throw new ReferenceTemplateError(
			field,
			"must be one line without control or invisible characters",
		);
	if (MARKUP.test(text) || LEADING_MARKUP.test(text))
		throw new ReferenceTemplateError(
			field,
			"must be plain text without Markdown or HTML (no ` < > [ ] | and no leading #, >, -, *)",
		);
	if (LINK.test(text))
		throw new ReferenceTemplateError(field, "must not hold a link");
	if ([...text].length > max)
		throw new ReferenceTemplateError(
			field,
			`must be at most ${max} characters`,
		);
	return text;
}

function record(
	value: unknown,
	field: string,
	keys: readonly string[],
): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new ReferenceTemplateError(field, "must be a JSON object");
	const unknown = Object.keys(value).find((k) => !keys.includes(k));
	if (unknown !== undefined)
		throw new ReferenceTemplateError(
			field,
			// the key itself is the caller's text, so it is not echoed beyond a plain short word
			`has an unknown field${/^[a-z_]{1,32}$/i.test(unknown) ? ` "${unknown}"` : ""}; it takes ${keys.join(", ")}`,
		);
	return value as Record<string, unknown>;
}

function list(
	value: unknown,
	field: string,
	min: number,
	max: number,
): unknown[] {
	if (!Array.isArray(value) || value.length < min || value.length > max)
		throw new ReferenceTemplateError(
			field,
			`must be a list of ${min} to ${max} items`,
		);
	return value;
}

/** Languages a shared voice preset speaks: a style needs a voice. */
const LANGUAGES = [...new Set(SHARED_VOICE_PRESETS.map((p) => p.language))];

const ids = (words: readonly { id: string }[]) =>
	words.map((w) => w.id).join(", ");

/** The 판단 칸 from parsed JSON, or a `ReferenceTemplateError` naming the first field that is not accepted. */
export function parseJudgement(value: unknown): TemplateJudgement {
	const max = JUDGEMENT_LIMITS;
	const v = record(value, "judgement", [
		"label",
		"summary",
		"card_summary",
		"language",
		"structure",
		"tone",
		"assets",
	]);
	if (v.language !== undefined && !LANGUAGES.includes(v.language as string))
		throw new ReferenceTemplateError(
			"language",
			`must be one of ${LANGUAGES.join(", ")}`,
		);
	const structure = list(v.structure, "structure", 1, max.steps).map(
		(item, i) => {
			const at = `structure[${i}]`;
			const s = record(item, at, ["role", "devices", "label", "rule"]);
			if (!isStepRole(s.role))
				throw new ReferenceTemplateError(
					`${at}.role`,
					`must be one of ${ids(STEP_ROLES)}`,
				);
			const devices =
				s.devices === undefined
					? []
					: list(s.devices, `${at}.devices`, 0, STEP_DEVICES.length);
			if (
				!devices.every(isStepDevice) ||
				new Set(devices).size !== devices.length
			)
				throw new ReferenceTemplateError(
					`${at}.devices`,
					`must be different ids of ${ids(STEP_DEVICES)}`,
				);
			return {
				role: s.role as string,
				...(devices.length ? { devices: devices as string[] } : {}),
				label: line(s.label, `${at}.label`, max.step_label),
				rule: line(s.rule, `${at}.rule`, max.step_rule),
			};
		},
	);
	const tone = list(v.tone, "tone", 1, max.tones).map((t, i) =>
		line(t, `tone[${i}]`, max.tone),
	);
	const assets = list(v.assets ?? [], "assets", 0, max.assets).map(
		(item, i) => {
			const a = record(item, `assets[${i}]`, ["use", "prefer"]);
			return {
				use: line(a.use, `assets[${i}].use`, max.asset_use),
				prefer: line(a.prefer, `assets[${i}].prefer`, max.asset_prefer),
			};
		},
	);
	return {
		label: line(v.label, "label", max.label),
		summary: line(v.summary, "summary", max.summary),
		card_summary: line(v.card_summary, "card_summary", max.card_summary),
		...(v.language === undefined ? {} : { language: v.language as string }),
		structure,
		tone,
		...(assets.length ? { assets } : {}),
	};
}

/** Every text of the 판단 칸 with the field it is in. */
export function judgementTexts(j: TemplateJudgement): [string, string][] {
	return [
		["label", j.label],
		["summary", j.summary],
		["card_summary", j.card_summary],
		...j.structure.flatMap((s, i): [string, string][] => [
			[`structure[${i}].label`, s.label],
			[`structure[${i}].rule`, s.rule],
		]),
		...j.tone.map((t, i): [string, string] => [`tone[${i}]`, t]),
		...(j.assets ?? []).flatMap((a, i): [string, string][] => [
			[`assets[${i}].use`, a.use],
			[`assets[${i}].prefer`, a.prefer],
		]),
	];
}

// both sides of the check go through here, so what the reference's own OCR or speech text carries unseen is dropped too
const words = (text: string): string[] =>
	stripUnseen(text)
		.normalize("NFKC")
		.toLowerCase()
		.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

const DENSE =
	/^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u;

/** Whether a run of `length` characters of `text` that passes `counts` is also in `other`. */
function sharesRun(
	text: string,
	other: string,
	length: number,
	counts: (run: string) => boolean = () => true,
): boolean {
	const chars = [...text];
	for (let i = 0; i + length <= chars.length; i++) {
		const run = chars.slice(i, i + length).join("");
		if (counts(run) && other.includes(run)) return true;
	}
	return false;
}

/**
 * The check against one source of the reference's words (its captions, or its speech): `lines` are its lines in time
 * order, so a run that goes over two captions of one sentence is found too. `REFERENCE_WORD_RUN` says what counts.
 */
export function wordRunCheck(
	lines: readonly string[],
): (text: string) => boolean {
	const all = lines.flatMap(words);
	const spaced = ` ${all.join(" ")} `;
	const joined = all.join("");
	const whole = lines.map(words).filter((w) => {
		const text = w.join("");
		return (
			[...text].length >= REFERENCE_WORD_RUN.line_chars &&
			(w.length >= 2 || DENSE.test(text))
		);
	});
	return (value) => {
		const own = words(value);
		const run = REFERENCE_WORD_RUN.words;
		for (let i = 0; i + run <= own.length; i++)
			if (spaced.includes(` ${own.slice(i, i + run).join(" ")} `)) return true;
		const text = own.join("");
		return (
			sharesRun(text, joined, REFERENCE_WORD_RUN.chars) ||
			sharesRun(text, joined, REFERENCE_WORD_RUN.dense_chars, (r) =>
				DENSE.test(r),
			) ||
			whole.some((w) => text.includes(w.join("")))
		);
	};
}
