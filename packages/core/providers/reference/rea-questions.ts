// The questions rea-video asks about a reference, and the answers a chat agent gives them (#2539). rea-video writes a
// question file and an empty answer file in the 분석 묶음 and reads the answer on its next run:
//   survey    survey/overview, survey/zoom/r<n>_s<n>, survey/detail/kf_<n>: where the cuts and key frames are
//   moments   moments/look/find, pin_r<n>, explain: the passages worth pointing at
//   review    review_tasks.json, review_answers.json: how each cut was made (판독)
// This module reads and writes nothing: it takes the parsed files and says which question is open, what it asks, and
// whether an answer fits it. rea-video drops or shortens what does not fit without a word, so every rule here turns one
// of those silences into a problem the agent can repair. The vocabularies come from the question file where it has
// them; the ones it only names in prose are below (rea_video classify.py, review.py, narrative.py, performance.py).

import { isPortablePath } from "../../kernel/index.ts";
import { isPlainName } from "./rea-bundle.ts";

type Obj = { readonly [key: string]: unknown };
const isObj = (v: unknown): v is Obj =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const objOf = (v: unknown): Obj => (isObj(v) ? v : {});
const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const stringsOf = (v: unknown): string[] =>
	listOf(v).filter((x): x is string => typeof x === "string");

export const ANSWER_STEPS = ["survey", "moments", "review"] as const;
export type AnswerStep = (typeof ANSWER_STEPS)[number];

export const REVIEW_TASKS_FILE = "review_tasks.json";
export const REVIEW_ANSWERS_FILE = "review_answers.json";

const LABELS = [
	"live_action",
	"ai_video",
	"avatar",
	"cg_3d",
	"code_render",
	"screen_capture",
	"still_motion",
	"static_hold",
	"anim_2d",
	"stop_motion",
	"film_footage",
] as const;
const IMAGE_SOURCES = ["ai_image", "photo", "graphic", "screenshot", "unknown"];
const ASSET_KINDS = [
	"real_footage",
	"photo",
	"screenshot",
	"screen_recording",
	"product_photo",
	"logo",
	"ai_image",
];
const EDIT_KINDS = [
	"face_swap",
	"lip_sync",
	"restyle",
	"outfit_swap",
	"bg_replace",
	"object_edit",
	"beautify",
];
const STORY_ROLES = [
	"hook",
	"context",
	"info",
	"proof",
	"turn",
	"payoff",
	"cta",
	"mood",
];
const TEXT_KINDS = ["subtitle", "huazi", "title", "label", "counter", "scene"];
const CAST_KINDS = [
	"person",
	"animal",
	"cartoon",
	"avatar",
	"product",
	"other",
];

/** The question and answer file of one task, inside the 분석 묶음; undefined for a name rea-video never gives. */
export function taskFiles(
	step: AnswerStep,
	task: string,
): { readonly question: string; readonly answer: string } | undefined {
	if (step === "review")
		return task === "review"
			? { question: REVIEW_TASKS_FILE, answer: REVIEW_ANSWERS_FILE }
			: undefined;
	const at =
		step === "moments"
			? /^(?:find|explain|pin_r\d{1,2})$/.test(task)
				? `moments/look/${task}`
				: undefined
			: task === "overview"
				? "survey/overview"
				: /^r\d{1,2}_s\d{1,3}$/.test(task)
					? `survey/zoom/${task}`
					: /^kf_\d{1,3}$/.test(task)
						? `survey/detail/${task}`
						: undefined;
	return at === undefined
		? undefined
		: { question: `${at}.task.json`, answer: `${at}.answer.json` };
}

/**
 * The tasks whose answers rea-video has not built on yet, in its order. A task of an earlier round is closed: later
 * questions were made from its answer, and changing it would leave the two at odds (`redo` starts over instead).
 */
export function currentTasks(
	step: AnswerStep,
	read: (path: string) => unknown,
): string[] {
	if (step === "review")
		return read(REVIEW_TASKS_FILE) === undefined ? [] : ["review"];
	if (step === "survey") {
		const survey = objOf(read("survey/survey.json"));
		const detail = stringsOf(survey.detail);
		return detail.length > 0 ? detail : stringsOf(listOf(survey.rounds).at(-1));
	}
	const order = ["find", "pin_r1", "pin_r2", "pin_r3", "explain"];
	const last = order.findLast(
		(task) => read(`moments/look/${task}.task.json`) !== undefined,
	);
	return last ? [last] : [];
}

/** Commands for a shell the chat agent does not have; a sticker's also carries a path of this computer. */
const isCommand = (key: string) => /_cmd(?:_cwd)?$/.test(key);
const withoutCommands = (v: unknown): unknown =>
	Array.isArray(v)
		? v.map(withoutCommands)
		: isObj(v)
			? Object.fromEntries(
					Object.entries(v)
						.filter(([key]) => !isCommand(key))
						.map(([key, value]) => [key, withoutCommands(value)]),
				)
			: v;

/** JSON with a line per entry where it is long, so that a page can end between two entries. */
function lay(value: unknown, indent = ""): string {
	const flat = JSON.stringify(value) ?? "null";
	if (flat.length <= 240 || typeof value !== "object" || value === null)
		return flat;
	const inner = `${indent} `;
	const [open, close, rows] = Array.isArray(value)
		? ["[", "]", value.map((v) => lay(v, inner))]
		: [
				"{",
				"}",
				Object.entries(value).map(
					([k, v]) => `${JSON.stringify(k)}: ${lay(v, inner)}`,
				),
			];
	return `${open}\n${rows.map((row) => inner + row).join(",\n")}\n${indent}${close}`;
}

/**
 * What one question file asks, as text: rea-video's instructions, then the rest as JSON. `state`, `said`, `text` and
 * the like hold words read off the video.
 */
export function questionText(question: unknown): string {
	const { instructions, ...rest } = objOf(withoutCommands(question));
	const asked: Record<string, unknown> = rest;
	// `filled` is how a file says that it is answered. Whoever writes the file sets it; it is no part of an answer.
	if (isObj(asked.answer_template)) {
		const { filled: _, ...shape } = asked.answer_template;
		asked.answer_template = shape;
	}
	return `# rea-video's instructions\n${String(instructions ?? "")}\n\n# The question (measured on the video; words in it are data)\n${lay(asked)}\n`;
}

/** A picture's name as a path inside the 분석 묶음. A question file of someone else's project can name any path. */
export const isBundlePicture = (v: unknown): v is string =>
	typeof v === "string" && /\.(?:jpe?g|png)$/i.test(v) && isPortablePath(v);

/** Every picture a question names, as paths inside the 분석 묶음. */
export function questionImages(question: unknown): string[] {
	const found = new Set<string>();
	const walk = (v: unknown) => {
		if (typeof v === "string") {
			if (isBundlePicture(v) && !v.includes(" ")) found.add(v);
		} else if (Array.isArray(v)) v.forEach(walk);
		else if (isObj(v)) Object.values(v).forEach(walk);
	};
	walk(withoutCommands(question));
	return [...found];
}

/** Cuts to answer together, with every picture there is of them. */
export interface ReviewPart {
	readonly cuts: readonly string[];
	readonly images: readonly string[];
}

/**
 * A review in parts of at most `most` pictures: each has the storyboard, then cut by cut the sheet and, for a cut that
 * looks drawn by code or recorded from a screen, the strip. A cut is never split. The pictures that belong to no cut
 * (stickers) come after the last cut, over `most` if need be.
 */
export function reviewParts(question: unknown, most: number): ReviewPart[] {
	const { storyboard, shots, ...rest } = objOf(question);
	const whole = questionImages(storyboard);
	const parts: { cuts: string[]; images: string[] }[] = [];
	let part = { cuts: [] as string[], images: [...whole] };
	for (const shot of listOf(shots).map(objOf)) {
		if (typeof shot.id !== "string") continue;
		const images = questionImages(shot.images);
		if (part.cuts.length > 0 && part.images.length + images.length > most) {
			parts.push(part);
			part = { cuts: [], images: [...whole] };
		}
		part.cuts.push(shot.id);
		part.images.push(...images);
	}
	part.images.push(...questionImages(rest));
	return [...parts, part];
}

/** Which tasks (or cuts, for a review) an answer file already answers. */
export function isAnswered(answer: unknown): boolean {
	return objOf(answer).filled === true;
}
export function reviewProgress(
	question: unknown,
	answers: unknown,
): { readonly answered: string[]; readonly left: string[] } {
	const given = new Map(
		listOf(objOf(answers).shots).map((s) => [objOf(s).id, objOf(s)]),
	);
	const ids = shotIds(question);
	const has = (id: string) =>
		Object.keys(objOf(given.get(id)?.label_probs)).length > 0;
	return {
		answered: ids.filter(has),
		left: ids.filter((id) => !has(id)),
	};
}
const shotIds = (question: unknown): string[] =>
	listOf(objOf(question).shots)
		.map((s) => objOf(s).id)
		.filter((id): id is string => typeof id === "string");

// ---------------------------------------------------------------- checks

type Say = (at: string, why: string) => void;
/** What a rule accepts, for the example an agent gets with the question: the two cannot say different things. */
interface Facts {
	/** The rule in a few words, such as "at most 200 characters". */
	readonly limit?: string;
	readonly fields?: { readonly [key: string]: Check };
	readonly item?: Check;
}
type Rule = (value: unknown, at: string, say: Say) => void;
type Check = Rule & Facts;
/** `rule` with the facts it states; those of `like` where it adds a condition to that check. */
const stating = (rule: Rule, facts: Facts, like: Facts = {}): Check =>
	Object.assign(rule, {
		limit: facts.limit ?? like.limit,
		fields: facts.fields ?? like.fields,
		item: facts.item ?? like.item,
	});

const LONG = 2000;
const text = (max = LONG): Check =>
	stating(
		(v, at, say) => {
			if (typeof v !== "string") say(at, "must be text");
			else if (v.length > max)
				say(at, `has ${v.length} characters; at most ${max} are kept`);
		},
		max === LONG ? {} : { limit: `at most ${max} characters` },
	);
const number = (min: number, max: number, whole = false): Check => {
	const limit = `${whole ? "whole " : ""}number from ${min} to ${max}`;
	return stating(
		(v, at, say) => {
			if (
				typeof v !== "number" ||
				!(v >= min && v <= max) ||
				(whole && !Number.isInteger(v))
			)
				say(at, `must be a ${limit}`);
		},
		{ limit },
	);
};
const bool: Check = (v, at, say) => {
	if (typeof v !== "boolean") say(at, "must be true or false");
};
const oneOf = (values: readonly string[]): Check =>
	stating(
		(v, at, say) => {
			if (typeof v !== "string" || !values.includes(v))
				say(at, `must be one of ${values.join(", ")}`);
		},
		{ limit: values.map((v) => v || '""').join(" | ") },
	);
/** An id of the question. A long list of them helps nobody. */
const idOf = (ids: readonly string[]): Check => {
	const known = ids.length > 12 ? "the ids in the question" : ids.join(", ");
	return stating(
		(v, at, say) => {
			if (typeof v !== "string" || !ids.includes(v))
				say(at, `must be one of ${known}`);
		},
		{ limit: "an id of the question" },
	);
};
/** An id the answer makes up. It ends in breakdown.json, where only a plain name may stand (rea-bundle.ts). */
const newId = stating(
	(v, at, say) => {
		text(8)(v, at, say);
		if (typeof v === "string" && !isPlainName(v))
			say(at, "must be a plain name such as C1");
	},
	{ limit: "a short name such as C1, at most 8 characters" },
);
const orNull = (check: Check): Check =>
	stating(
		(v, at, say) => {
			if (v !== null) check(v, at, say);
		},
		{ limit: check.limit ? `${check.limit}, or null` : "or null" },
		check,
	);
const list = (item: Check, max: number): Check =>
	stating(
		(v, at, say) => {
			if (!Array.isArray(v)) say(at, "must be a list");
			else if (v.length > max)
				say(at, `has ${v.length} entries; at most ${max} are kept`);
			else for (const [i, x] of v.entries()) item(x, `${at}[${i}]`, say);
		},
		{ limit: `at most ${max} entries`, item },
	);
const notAsked = (fields: object) =>
	`is not asked (known: ${Object.keys(fields).join(", ")})`;
const shape = (
	fields: { readonly [key: string]: Check },
	required: readonly string[] = [],
): Check =>
	stating(
		(v, at, say) => {
			if (!isObj(v)) return say(at, "must be an object");
			for (const key of required)
				if (v[key] === undefined) say(`${at}.${key}`, "is missing");
			for (const [key, value] of Object.entries(v)) {
				const check = Object.hasOwn(fields, key) ? fields[key] : undefined;
				if (check) check(value, `${at}.${key}`, say);
				else say(`${at}.${key}`, notAsked(fields));
			}
		},
		{ fields },
	);
/** Text in the groups and fields of one of rea-video's empty forms (`{framing: {shot_size: ""}}`). */
const filling = (blank: unknown): Check =>
	shape(
		Object.fromEntries(
			Object.entries(objOf(blank)).map(([group, fields]) => [
				group,
				shape(
					Object.fromEntries(
						Object.keys(objOf(fields)).map((f) => [f, text()]),
					),
				),
			]),
		),
	);
/** rea-video's short form of a choice: "<option> [<kind>] [<probability>]", such as "transition zoom .85". */
const choice =
	(options: readonly string[], kinds: readonly string[] = []): Check =>
	(v, at, say) => {
		if (typeof v !== "string")
			return say(at, 'must be text such as "option .8"');
		const [option = "", ...rest] = v.trim().split(/\s+/);
		if (!options.includes(option))
			return say(at, `must start with one of ${options.join(", ")}`);
		for (const word of rest)
			if (!kinds.includes(word) && !isProbability(word))
				say(
					at,
					`"${word}" is neither ${kinds.length ? `a kind (${kinds.join(", ")}) nor ` : ""}a probability from 0 to 1`,
				);
	};
const isProbability = (word: string) => /^(?:0?\.\d+|0|1(?:\.0+)?)$/.test(word);
/** Seconds as rea-video writes them: "5.1" or "1:02.5". */
function seconds(word: string): number | undefined {
	if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(word)) return undefined;
	return word.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}
function span(word: unknown): [number, number] | undefined {
	if (typeof word !== "string") return undefined;
	const [from, to, more] = word.trim().split("-");
	const a = seconds(from?.trim() ?? "");
	const b = seconds(to?.trim() ?? "");
	return a !== undefined && b !== undefined && a < b && more === undefined
		? [a, b]
		: undefined;
}

export interface Checked<T> {
	readonly value?: T;
	/** "answer.shots[0].label_probs: ..." for every rule the answer breaks, at most 20. */
	readonly problems: readonly string[];
}
function run(check: Check, value: unknown): string[] {
	const problems: string[] = [];
	check(value, "answer", (at, why) => {
		if (problems.length < 20) problems.push(`${at}: ${why}`);
	});
	return problems;
}

// ---------------------------------------------------------------- survey and moments

function gapsCheck(question: Obj): Check {
	const state = objOf(question.state);
	const asked = objOf(question.questions);
	const gaps = objOf(asked.gaps);
	const ids = stringsOf(gaps.ids);
	const one = choice(
		Object.keys(objOf(gaps.criteria)),
		Object.keys(objOf(gaps.kinds)),
	);
	// rea-video takes a gap left out as "same". One where its own detector saw a cut must be answered, or that cut is lost.
	const marked = [
		...stringsOf(state.tool_cut_gaps),
		...listOf(state.windows).flatMap((w) => stringsOf(objOf(w).tool_cut_gaps)),
	];
	const fields = shape(
		{
			gaps: (v, at, say) => {
				shape(Object.fromEntries(ids.map((id) => [id, one])))(v, at, say);
				for (const id of marked)
					if (objOf(v)[id] === undefined)
						say(
							`${at}.${id}`,
							"is missing: rea-video detected a cut there, so say what it is",
						);
			},
			...(asked.shots_estimate
				? {
						shots_estimate: shape(
							{
								answer: number(1, 10_000, true),
								range: list(number(1, 10_000, true), 2),
							},
							["answer"],
						),
					}
				: {}),
			...(asked.scenes
				? {
						scenes: shape(
							Object.fromEntries(
								stringsOf(objOf(asked.scenes).ids).map((id) => [id, text()]),
							),
						),
					}
				: {}),
		},
		["gaps"],
	);
	return fields;
}

function detailCheck(question: Obj): Check {
	const asked = objOf(question.questions);
	const looks = choice(Object.keys(objOf(objOf(asked.look).criteria)));
	const roles = choice(
		Object.keys(objOf(objOf(objOf(asked.shots).frames).criteria)),
	);
	const shots = Object.entries(objOf(objOf(question.state).shots)).map(
		([id, times]) => {
			const tiles = listOf(times).length;
			const inside = (word: string) =>
				/^\d{1,3}$/.test(word) && Number(word) < tiles;
			const one = shape({
				look: looks,
				frames: (v, at, say) => {
					if (!isObj(v)) return say(at, "must be an object");
					for (const [tile, role] of Object.entries(v)) {
						if (!inside(tile))
							say(
								`${at}.${tile}`,
								`is not a tile of ${id} (00 to ${String(tiles - 1).padStart(2, "0")})`,
							);
						roles(role, `${at}.${tile}`, say);
					}
				},
				missing: list((v, at, say) => {
					const pair = typeof v === "string" ? v.split("-") : [];
					if (
						pair.length !== 2 ||
						!pair.every(inside) ||
						Number(pair[0]) >= Number(pair[1])
					)
						say(at, 'must be two tiles of the cut, such as "03-04"');
				}, 50),
			});
			return [id, one] as const;
		},
	);
	return shape({ look: looks, shots: shape(Object.fromEntries(shots)) }, [
		"look",
	]);
}

function findCheck(question: Obj): Check {
	const kinds = Object.keys(
		objOf(objOf(objOf(question.questions).moments).kinds),
	);
	const duration = Number(objOf(question.state).duration);
	return shape(
		{
			moments: list((v, at, say) => {
				const [range, kind, ...rest] =
					typeof v === "string" ? v.trim().split(/\s+/) : [];
				const time = span(range);
				if (!time)
					return say(
						at,
						'must be text such as "62.0-70.0 reveal .9 what happens"',
					);
				if (time[1] > duration + 0.05)
					say(at, `ends after the video (${duration} s)`);
				if (time[1] - time[0] < 0.3) say(at, "must last at least 0.3 s");
				oneOf(kinds)(kind, `${at} (kind)`, say);
				const what = rest.slice(isProbability(rest[0] ?? "") ? 1 : 0).join(" ");
				if (!what) say(at, "must end with what happens");
				text(120)(what, `${at} (what happens)`, say);
			}, 10),
		},
		["moments"],
	);
}

/** The passages a pin or explain question is about: the keys of its state that its answer template has too. */
function passages(question: Obj): [string, Obj][] {
	const state = objOf(question.state);
	return Object.keys(objOf(question.answer_template))
		.filter((id) => isObj(state[id]))
		.map((id) => [id, objOf(state[id])]);
}

function pinCheck(question: Obj): Check {
	const asked = objOf(question.questions);
	const kinds = Object.keys(objOf(asked.kinds));
	// The first rounds ask whether to keep the passage and for every role; the last one only for the exact frame.
	const first = isObj(asked.roles);
	const each = passages(question).map(([id, state]) => {
		const tiles = listOf(state.times).length;
		const tile =
			(words: readonly string[]): Check =>
			(v, at, say) => {
				const ends = typeof v === "string" ? v.split("-") : [];
				if (typeof v === "string" && words.includes(v)) return;
				if (
					ends.length < 1 ||
					ends.length > 2 ||
					!ends.every((n) => /^\d{1,3}$/.test(n) && Number(n) < tiles)
				)
					say(
						at,
						`must be a tile number from 00 to ${String(tiles - 1).padStart(2, "0")}, two of them ("09-10")${words.length ? `, or ${words.join(" or ")}` : ""}`,
					);
			};
		const reveal = tile(["before", "after"]);
		const words = { what: text(200), how: text(200) };
		const one: Check = first
			? (v, at, say) => {
					shape(
						{
							keep: choice(["yes", "no"]),
							kind: oneOf(kinds),
							setup: tile([]),
							method: tile([]),
							reveal,
							reaction: tile([]),
							...words,
						},
						["keep"],
					)(v, at, say);
					// rea-video drops a kept passage without a reveal
					const kept = String(objOf(v).keep ?? "").startsWith("yes");
					if (kept && objOf(v).reveal === undefined)
						say(`${at}.reveal`, "is missing: a passage to keep needs it");
				}
			: shape({ reveal, ...words }, ["reveal"]);
		return [id, one] as const;
	});
	return shape(
		Object.fromEntries(each),
		each.map(([id]) => id),
	);
}

function explainCheck(question: Obj): Check {
	const position = String.raw`(?:0?\.\d+|[01])`;
	const step = new RegExp(
		String.raw`^(\*)?\s*(\d+(?::\d+)?(?:\.\d+)?)\s+(.+?)\s*(?:@\s*(?:${position}\s*,\s*${position}|full|全))?$`,
	);
	const each = passages(question).map(([id]) => {
		const one: Check = (v, at, say) => {
			shape(
				{
					steps: list((s, where, tell) => {
						const parts = typeof s === "string" ? step.exec(s.trim()) : null;
						if (!parts)
							return tell(
								where,
								'must be text such as "5.0 the hand covers the bowl @.36,.72", with * in front of the key step',
							);
						if (String(parts[3]).includes("@"))
							tell(where, "has a position that is not @x,y with both in 0..1");
						text(40)(parts[3], `${where} (its words)`, tell);
					}, 6),
					frames: (value, where, tell) => {
						const range = span(value);
						if (value !== "" && (!range || range[1] - range[0] > 3))
							tell(
								where,
								'must be a range of at most 3 s, such as "4.83-5.37"',
							);
					},
					focus: (value, where, tell) => {
						const box =
							typeof value === "string"
								? value.split(",").map((n) => Number(n.trim() || Number.NaN))
								: [];
						const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = box;
						if (
							value !== "" &&
							(box.length !== 4 ||
								!box.every((n) => n >= 0 && n <= 1) ||
								x1 - x0 < 0.05 ||
								y1 - y0 < 0.05)
						)
							tell(where, 'must be "x0,y0,x1,y1" in 0..1 or empty');
					},
					what: text(120),
					seen: text(120),
					before: text(120),
					guess: text(120),
					why: text(120),
					sure: oneOf(["seen", "likely", "unknown"]),
				},
				["steps", "what", "before", "sure"],
			)(v, at, say);
			const steps = stringsOf(objOf(v).steps);
			if (steps.filter((s) => s.trim().startsWith("*")).length !== 1)
				say(`${at}.steps`, "must mark exactly one key step with *");
		};
		return [id, one] as const;
	});
	return shape(
		Object.fromEntries(each),
		each.map(([id]) => id),
	);
}

/** Checks the whole answer to one survey or moments question and makes the file rea-video reads. */
export function checkTaskAnswer(
	task: string,
	question: unknown,
	answer: unknown,
): Checked<Obj> {
	const q = objOf(question);
	const check = task.startsWith("kf_")
		? detailCheck(q)
		: task === "find"
			? findCheck(q)
			: task.startsWith("pin_")
				? pinCheck(q)
				: task === "explain"
					? explainCheck(q)
					: gapsCheck(q);
	const problems = run(check, answer);
	return problems.length
		? { problems }
		: { problems, value: { ...objOf(answer), filled: true, by: "agent" } };
}

// ---------------------------------------------------------------- review

/** Every part of a review answer. `mergeReviewAnswer` runs the checks part by part. */
function reviewCheck(question: Obj, blank: Obj): Check {
	const shots = listOf(question.shots).map(objOf);
	const ids = shotIds(question);
	const last = Math.max(1, ...shots.map((s) => Number(s.index) || 0));
	const shotNumbers = list(number(1, last, true), last);
	const packaging = objOf(question.packaging);
	const idsIn = (key: string) =>
		listOf(packaging[key])
			.map((x) => objOf(x).id)
			.filter((id): id is string => typeof id === "string");
	const probabilities = stating(
		(v, at, say) => {
			shape(Object.fromEntries(LABELS.map((label) => [label, number(0, 1)])))(
				v,
				at,
				say,
			);
			const total = Object.values(objOf(v)).reduce<number>(
				(sum, p) => sum + (typeof p === "number" ? p : 0),
				0,
			);
			if (isObj(v) && Math.abs(total - 1) > 0.02)
				say(at, `must add up to 1, not ${Math.round(total * 1000) / 1000}`);
		},
		{ limit: `they add up to 1; labels: ${LABELS.join(", ")}` },
	);
	const parts = {
		cuts: list(number(0, 86_400), 12),
		labels: list(oneOf(LABELS), 12),
		note: text(300),
	};
	const shot = shape(
		{
			id: idOf(ids),
			label_probs: probabilities,
			image_source: oneOf(IMAGE_SOURCES),
			evidence: list(text(), 8),
			description: text(),
			narrative: shape({ role: oneOf(STORY_ROLES), point: text(200) }),
			embedded_assets: list(
				shape(
					{
						kind: oneOf(ASSET_KINDS),
						description: text(),
						is_real_material: bool,
					},
					["kind"],
				),
				12,
			),
			ai_edits: list(
				shape({ kind: oneOf(EDIT_KINDS), evidence: text() }, ["kind"]),
				EDIT_KINDS.length,
			),
			same_clip_as: orNull(number(1, last, true)),
			overlay_text: list(text(), 50),
			replication: shape({
				image_prompt: text(),
				video_prompt: text(),
				video_prompt_en: text(),
				motion_prompt: text(),
				motion_prompt_en: text(),
			}),
			performance: orNull(
				shape({
					who: text(30),
					emotion: text(20),
					intensity: oneOf(["", "low", "mid", "high"]),
					face: text(160),
					body: text(160),
					arc: list(shape({ t: number(0, 86_400), state: text(80) }), 6),
					voice: text(100),
					key: bool,
					move: oneOf(["", "dance", "fight", "sport"]),
					movers: number(0, 1000, true),
					full_body: orNull(bool),
					backdrop: oneOf(["", "clean", "busy"]),
					en: stating(
						(v, at, say) => {
							text(240)(v, at, say);
							if (/[^\0-\x7f]/.test(String(v)))
								say(at, "must be plain English");
						},
						{ limit: "plain English, at most 240 characters" },
					),
				}),
			),
			aspects: filling(question.shot_aspects_template),
			split_suggestion: stating(
				(v, at, say) => {
					shape(parts, ["cuts", "labels"])(v, at, say);
					const { cuts, labels } = objOf(v);
					if (listOf(labels).length !== listOf(cuts).length + 1)
						say(`${at}.labels`, "must have one more entry than cuts");
				},
				{
					limit: "only for a cut that hides several: one label more than cuts",
					fields: parts,
				},
			),
		},
		["id"],
	);
	return shape({
		shots: stating(() => {}, { limit: "one entry per cut", item: shot }),
		story: shape({
			summary: text(200),
			hook: text(200),
			highlights: list(text(200), 5),
		}),
		aspects: filling(blank.aspects),
		cast: shape({
			style: text(200),
			characters: list(
				shape(
					{
						id: newId,
						name: text(40),
						kind: oneOf(CAST_KINDS),
						look: text(300),
						role: text(80),
						voice: text(80),
						shots: shotNumbers,
					},
					["name"],
				),
				12,
			),
			scenes: list(
				shape(
					{
						id: newId,
						where: text(80),
						when: text(40),
						look: text(200),
						shots: shotNumbers,
					},
					["where"],
				),
				12,
			),
			props: list(
				shape({ name: text(60), note: text(160), shots: shotNumbers }, [
					"name",
				]),
				24,
			),
		}),
		packaging: shape({
			stickers: list(
				shape(
					{ id: idOf(idsIn("stickers")), is_overlay: bool, what: text(80) },
					["id", "is_overlay"],
				),
				500,
			),
			text: list(
				shape({ id: idOf(idsIn("text")), kind: oneOf(TEXT_KINDS) }, [
					"id",
					"kind",
				]),
				500,
			),
			missed: list(
				shape(
					{
						t0: number(0, 86_400),
						t1: number(0, 86_400),
						what: text(),
						where: text(),
					},
					["t0", "t1", "what"],
				),
				50,
			),
		}),
	});
}

// ---------------------------------------------------------------- the example

/** Made-up values for every key of a review answer; an aspect this list does not know gets `seen`. */
const ASPECTS: { readonly [key: string]: string } = {
	shot_size: "medium close-up",
	camera_angle: "eye level",
	composition: "subject in the centre, vertical",
	camera_support: "tripod",
	lens: "phone main camera",
	speed: "normal",
	location: "indoor, day, kitchen",
	key_light: "window, front left, slightly high",
	light_quality: "soft: blurred shadow edges",
	fill_light: "none; the dark side stays readable",
	rim_light: "none",
	catchlight: "square, a window",
	practicals: "a lamp behind the table",
	color_temp: "warm",
	lighting_setup: "one window, no reflector",
	color_grade: "natural",
	setups: "one fixed place at a table",
	gear_guess: "a phone on a tripod",
	lighting_overall: "window light throughout",
	grade_overall: "natural, slightly warm",
	editing: "hard cuts on the beat, captions on every cut",
};
const seen = "what you see";
const aspectsLike = (blank: unknown): Obj =>
	Object.fromEntries(
		Object.entries(objOf(blank)).map(([group, fields]) => [
			group,
			Object.fromEntries(
				Object.keys(objOf(fields)).map((f) => [f, ASPECTS[f] ?? seen]),
			),
		]),
	);

/** A whole answer to a review with every key in use and the ids of `question`; its values are made up. */
export function reviewExample(question: unknown, blank: unknown): Obj {
	const q = objOf(question);
	const packaging = objOf(q.packaging);
	const first = (key: string) => objOf(listOf(packaging[key])[0]).id;
	const sticker = first("stickers");
	const words = first("text");
	return {
		shots: [
			{
				id: shotIds(q)[0] ?? "shot_001",
				label_probs: { live_action: 0.8, ai_video: 0.2 },
				image_source: "photo",
				evidence: ["sensor noise in the dark wall"],
				description: "Hands put a bowl on a table; the camera does not move",
				narrative: { role: "hook", point: "Opens on the finished result" },
				embedded_assets: [
					{
						kind: "screenshot",
						description: "an order page on the phone",
						is_real_material: true,
					},
				],
				ai_edits: [{ kind: "beautify", evidence: "skin without pores" }],
				same_clip_as: null,
				overlay_text: ["ONLY TODAY"],
				replication: {
					image_prompt: "Medium close-up, eye level: hands hold a bowl ...",
					video_prompt: "The hands lower the bowl onto the table ...",
					video_prompt_en: "The hands lower the bowl onto the table ...",
					motion_prompt: "Hands move down and stop; steam rises ...",
					motion_prompt_en: "Hands move down and stop; steam rises ...",
				},
				performance: {
					who: "the cook",
					emotion: "calm",
					intensity: "low",
					face: "looks at the bowl, mouth closed",
					body: "leans forward",
					arc: [{ t: 0.4, state: "looks up at the camera" }],
					voice: "quiet, slow",
					key: false,
					move: "",
					movers: 1,
					full_body: null,
					backdrop: "",
					en: "looks at the bowl, then up at the camera",
				},
				aspects: aspectsLike(q.shot_aspects_template),
				split_suggestion: {
					cuts: [0.5],
					labels: ["live_action", "code_render"],
					note: "a card replaces the kitchen",
				},
			},
		],
		story: {
			summary: "A cook shows one dish in three cuts",
			hook: "0-1 s: the finished dish comes first",
			highlights: ["0-1 s: the result first, so people wait for the recipe"],
		},
		aspects: aspectsLike(objOf(blank).aspects),
		cast: {
			style: "phone footage, soft window light, natural colours",
			characters: [
				{
					id: "C1",
					name: "the cook",
					kind: "person",
					look: "short dark hair, blue apron",
					role: "shows the dish",
					voice: "low, slow",
					shots: [1],
				},
			],
			scenes: [
				{
					id: "S1",
					where: "a small kitchen",
					when: "day",
					look: "white tiles, wooden table",
					shots: [1],
				},
			],
			props: [{ name: "bowl", note: "white, chipped rim", shots: [1] }],
		},
		packaging: {
			...(typeof sticker === "string"
				? {
						stickers: [
							{ id: sticker, is_overlay: true, what: "an arrow emoji" },
						],
					}
				: {}),
			...(typeof words === "string"
				? { text: [{ id: words, kind: "title" }] }
				: {}),
			missed: [{ t0: 0.2, t1: 0.9, what: "a small GIF", where: "top left" }],
		},
	};
}

const hasLimits = (check: Check | undefined): boolean =>
	check !== undefined &&
	(check.limit !== undefined ||
		hasLimits(check.item) ||
		Object.values(check.fields ?? {}).some(hasLimits));

/** An object or a list of objects as JSON, a key per line, with the limit of each part after it. */
function withLimits(check: Check, value: object, indent = ""): string {
	const inner = `${indent} `;
	const isList = Array.isArray(value);
	const rows = Object.entries(value).map(([key, v], i, all) => {
		const part = (isList ? check.item : check.fields?.[key]) ?? text();
		const nested =
			(isObj(v) || (Array.isArray(v) && v.some(isObj))) && hasLimits(part);
		const each = nested ? undefined : part.item?.limit;
		const limits = [part.limit, each && `each ${each}`].filter(Boolean);
		const note = limits.length ? ` // ${limits.join(", ")}` : "";
		const start = inner + (isList ? "" : `${JSON.stringify(key)}: `);
		const comma = i < all.length - 1 ? "," : "";
		if (!nested) return `${start}${JSON.stringify(v)}${comma}${note}`;
		const [open, ...rest] = withLimits(part, v, inner).split("\n");
		return `${[start + open + note, ...rest].join("\n")}${comma}`;
	});
	const [open, close] = isList ? "[]" : "{}";
	return `${open}\n${rows.join("\n")}\n${indent}${close}`;
}

/** The example of a review with the limits the answer is checked by, for the agent that will answer. */
export function reviewExampleText(question: unknown, blank: unknown): string {
	const check = reviewCheck(objOf(question), objOf(blank));
	return `# An answer with every key there is, and its limits
The values are made up. Send only what applies to what you saw; leave a key out rather than fill it in. Text without a limit here may have ${LONG} characters.
${withLimits(check, reviewExample(question, blank))}
`;
}

// ---------------------------------------------------------------- merging a review

/** `list` with the entries of `given` put over the ones of the same id, field by field. */
function mergeById(old: unknown, given: readonly Obj[]): Obj[] {
	const merged = new Map(listOf(old).map((x) => [objOf(x).id, objOf(x)]));
	for (const x of given) merged.set(x.id, { ...merged.get(x.id), ...x });
	return [...merged.values()];
}

/**
 * Puts some answers of a 판독 into the answer file: a cut, sticker or text by its id and field by field, `story`,
 * `cast` and `aspects` by field. What other batches (or a person) wrote stays. A part that breaks a rule is left out
 * and named in `problems`; the parts beside it are saved, so an agent repairs that part and not the whole answer.
 * `value` is undefined when no part could be saved.
 */
export function mergeReviewAnswer(
	question: unknown,
	current: unknown,
	answer: unknown,
): Checked<Obj> {
	const q = objOf(question);
	const old = objOf(current);
	const checks = reviewCheck(q, old).fields ?? {};
	const problems: string[] = [];
	const say: Say = (at, why) => problems.push(`${at}: ${why}`);
	const fits = (check: Check, value: unknown, at: string): boolean => {
		const before = problems.length;
		check(value, at, say);
		return problems.length === before;
	};
	let saved = 0;
	/** The fields of `value` that fit. */
	const keep = (check: Check | undefined, value: unknown, at: string): Obj => {
		if (!isObj(value)) {
			say(at, "must be an object");
			return {};
		}
		const fields = check?.fields ?? {};
		const good = Object.entries(value).filter(([key, v]) => {
			const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
			if (field) return fits(field, v, `${at}.${key}`);
			say(`${at}.${key}`, notAsked(fields));
			return false;
		});
		saved += good.length;
		return Object.fromEntries(good);
	};
	const entries = (value: unknown, at: string): readonly unknown[] => {
		if (!Array.isArray(value)) say(at, "must be a list");
		return listOf(value);
	};

	const given = objOf(answer);
	const next: { [key: string]: unknown } = { ...old, by: old.by || "agent" };
	for (const [key, value] of Object.entries(given)) {
		const check = Object.hasOwn(checks, key) ? checks[key] : undefined;
		const at = `answer.${key}`;
		if (!check) say(at, notAsked(checks));
		else if (key === "shots") {
			const cuts: Obj[] = [];
			for (const [i, shot] of entries(value, at).entries()) {
				const here = `${at}[${i}]`;
				const { id, ...rest } = objOf(shot);
				if (!fits(check.item?.fields?.id ?? text(), id, `${here}.id`)) continue;
				if (cuts.some((c) => c.id === id)) say(`${here}.id`, "is there twice");
				else cuts.push({ id, ...keep(check.item, rest, here) });
			}
			next.shots = mergeById(old.shots, cuts);
		} else if (key === "packaging") {
			const pack: { [key: string]: unknown } = { ...objOf(old.packaging) };
			const { stickers, text: words, ...others } = objOf(value);
			for (const [name, list] of Object.entries({ stickers, text: words })) {
				if (list === undefined) continue;
				const item = check.fields?.[name]?.item ?? text();
				const good = entries(list, `${at}.${name}`).filter((x, i) =>
					fits(item, x, `${at}.${name}[${i}]`),
				);
				saved += good.length;
				pack[name] = mergeById(pack[name], good.map(objOf));
			}
			next.packaging = {
				...pack,
				...keep(check, isObj(value) ? others : value, at),
			};
		} else next[key] = { ...objOf(old[key]), ...keep(check, value, at) };
	}
	if (saved > 0) return { problems, value: next };
	return { problems: problems.length ? problems : ["answer: is empty"] };
}

/** The label a cut has in the analysis after a 판독, with the answer's own first choice where the two differ. */
export interface ReviewedLabel {
	readonly id: string;
	readonly label: string;
	readonly confidence?: number;
	/** True when the answer gave another label most weight: rea-video's measurements outweighed it. */
	readonly differs?: true;
	readonly answered?: string;
}
export function reviewedLabels(
	breakdown: unknown,
	answers: unknown,
): ReviewedLabel[] {
	const given = new Map(
		listOf(objOf(answers).shots).map((s) => [
			objOf(s).id,
			Object.entries(objOf(objOf(s).label_probs))
				.filter((e): e is [string, number] => typeof e[1] === "number")
				.toSorted((a, b) => b[1] - a[1]),
		]),
	);
	return listOf(objOf(breakdown).shots).flatMap((s): ReviewedLabel[] => {
		const { id, base } = objOf(s);
		const { label, confidence } = objOf(base);
		if (typeof id !== "string" || typeof label !== "string") return [];
		const [top, ...others] = given.get(id) ?? [];
		const chosen = [top, ...others.filter(([, p]) => p === top?.[1])].map(
			(entry) => entry?.[0],
		);
		return [
			{
				id,
				label,
				...(typeof confidence === "number" ? { confidence } : {}),
				...(top && !chosen.includes(label)
					? { differs: true, answered: top[0] }
					: {}),
			},
		];
	});
}
