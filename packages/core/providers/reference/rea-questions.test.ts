// The answers a chat agent gives to rea-video's questions. rea-video itself drops or cuts short what does not fit, so
// each rule is tested by the silence it replaces. The question shapes are the ones rea-video 0.1.0 wrote for a
// synthetic video (2026-12-23).
import { describe, expect, test } from "bun:test";
import {
	checkTaskAnswer,
	currentTasks,
	mergeReviewAnswer,
	questionImages,
	questionText,
	reviewExample,
	reviewExampleText,
	reviewedLabels,
	reviewParts,
	reviewProgress,
	taskFiles,
} from "./rea-questions.ts";

const criteria = { same: "", busy: "", cut: "", transition: "", unsure: "" };
const overview = {
	id: "overview",
	images: ["survey/overview.jpg"],
	state: { duration: 9, tool_cut_gaps: ["g01"] },
	questions: {
		shots_estimate: { type: "integer" },
		gaps: {
			ids: ["g00", "g01", "g02"],
			criteria,
			kinds: { cut: "", zoom: "" },
		},
	},
};
const zoom = {
	id: "r2_s01",
	state: { windows: [{ id: "r2_01", tool_cut_gaps: ["r2_01.01"] }] },
	questions: {
		scenes: { ids: ["r2_01"] },
		gaps: { ids: ["r2_01.00", "r2_01.01"], criteria, kinds: { cut: "" } },
	},
};
const detail = {
	id: "kf_01",
	state: { shots: { shot_001: [0, 0.5, 1, 1.5], shot_002: [3] } },
	questions: {
		look: { criteria: { code_render: "", live_action: "" } },
		shots: { frames: { criteria: { first: "", extreme: "" } } },
	},
};
const kinds = { reveal: "", twist: "" };
const find = { state: { duration: 9 }, questions: { moments: { kinds } } };
const pin = {
	state: { video: "v.mp4", M1: { times: [2, 2.1, 2.2, 2.3] } },
	questions: { roles: { reveal: "" }, kinds },
	answer_template: { filled: true, M1: {} },
};
const pinAgain = {
	...pin,
	questions: { reveal: "" },
	answer_template: { filled: true, M1: { reveal: "" } },
};
const explain = {
	state: { M1: { times: [2, 2.1] } },
	answer_template: { filled: true, M1: { steps: [] } },
};
const explained = {
	steps: ["2.9 test pattern", "*3.0 fractal appears @.36,.73", "3.5 all @full"],
	frames: "2.9-3.2",
	focus: ".1,.2,.5,.9",
	what: "the pattern turns into a fractal",
	before: "the pattern",
	sure: "seen",
};

describe("which question is open", () => {
	const reading = (files: { [path: string]: unknown }) => (path: string) =>
		files[path];
	test("survey: the last round of cuts, then the key frame sheets", () => {
		const rounds = [["overview"], ["r2_s01", "r2_s02"]];
		expect(
			currentTasks("survey", reading({ "survey/survey.json": { rounds } })),
		).toEqual(["r2_s01", "r2_s02"]);
		expect(
			currentTasks(
				"survey",
				reading({ "survey/survey.json": { rounds, detail: ["kf_01"] } }),
			),
		).toEqual(["kf_01"]);
		expect(currentTasks("survey", reading({}))).toEqual([]);
	});
	test("moments: only the last question, because the others were built on", () => {
		const file = (task: string) => `moments/look/${task}.task.json`;
		expect(
			currentTasks(
				"moments",
				reading({ [file("find")]: {}, [file("pin_r1")]: {} }),
			),
		).toEqual(["pin_r1"]);
	});
	test("a task name is only ever one rea-video gives", () => {
		for (const bad of [
			"../overview",
			"overview/../../x",
			"find",
			"r2_s01/../..",
			"",
		])
			expect(taskFiles("survey", bad)).toBeUndefined();
		expect(taskFiles("moments", "overview")).toBeUndefined();
		expect(taskFiles("survey", "r2_s01")?.answer).toBe(
			"survey/zoom/r2_s01.answer.json",
		);
	});
});

describe("survey and moments answers", () => {
	const problems = (task: string, question: object, answer: unknown) =>
		checkTaskAnswer(task, question, answer).problems;

	test("an answer that fits becomes the file rea-video reads", () => {
		expect(
			checkTaskAnswer("overview", overview, {
				gaps: { g01: "transition zoom .85" },
				shots_estimate: { answer: 3, range: [2, 4] },
			}),
		).toEqual({
			problems: [],
			value: {
				gaps: { g01: "transition zoom .85" },
				shots_estimate: { answer: 3, range: [2, 4] },
				filled: true,
				by: "agent",
			},
		});
		for (const [task, question, answer] of [
			["r2_s01", zoom, { gaps: { "r2_01.01": "cut" }, scenes: { r2_01: "" } }],
			["kf_01", detail, { look: "code_render .9" }],
			[
				"kf_01",
				detail,
				{
					look: "code_render",
					shots: {
						shot_001: {
							frames: { "02": "extreme .8" },
							missing: ["02-03"],
							look: "live_action .7",
						},
					},
				},
			],
			["find", find, { moments: [] }],
			["find", find, { moments: ["2.0-4.5 reveal .9 it changes"] }],
			["pin_r1", pin, { M1: { keep: "no .8" } }],
			["pin_r1", pin, { M1: { keep: "yes .9", reveal: "02-03" } }],
			["pin_r1", pin, { M1: { keep: "yes", reveal: "after" } }],
			["pin_r2", pinAgain, { M1: { reveal: "00" } }],
			["explain", explain, { M1: explained }],
		] as const)
			expect(problems(task, question, answer), JSON.stringify(answer)).toEqual(
				[],
			);
	});

	test.each([
		// a gap its detector marked, left out: rea-video would read it as "same" and lose the cut
		["overview", overview, { gaps: {} }, "answer.gaps.g01: is missing"],
		["r2_s01", zoom, { gaps: {} }, "answer.gaps.r2_01.01: is missing"],
		// ids, options and kinds it does not know are skipped
		[
			"overview",
			overview,
			{ gaps: { g01: "cut", g09: "cut" } },
			"answer.gaps.g09: is not asked",
		],
		["overview", overview, { gaps: { g01: "chop" } }, "must start with one of"],
		[
			"overview",
			overview,
			{ gaps: { g01: "cut whirl" } },
			'"whirl" is neither a kind',
		],
		[
			"overview",
			overview,
			{ gaps: { g01: "cut 1.4" } },
			'"1.4" is neither a kind',
		],
		["kf_01", detail, { shots: {} }, "answer.look: is missing"],
		[
			"kf_01",
			detail,
			{
				look: "code_render",
				shots: { shot_002: { frames: { "01": "first" } } },
			},
			"is not a tile of shot_002 (00 to 00)",
		],
		[
			"kf_01",
			detail,
			{ look: "code_render", shots: { shot_001: { missing: ["03-02"] } } },
			"must be two tiles",
		],
		// lines of `moments` it cannot read vanish from the list
		["find", find, { moments: ["at the start"] }, "must be text such as"],
		["find", find, { moments: ["2.0-4.5 wow .9 x"] }, "must be one of reveal"],
		[
			"find",
			find,
			{ moments: ["8.0-12.0 reveal .9 x"] },
			"ends after the video",
		],
		["find", find, { moments: ["2.0-2.1 reveal .9 x"] }, "at least 0.3 s"],
		// a kept passage without a reveal is dropped
		["pin_r1", pin, { M1: { keep: "yes .9" } }, "answer.M1.reveal: is missing"],
		["pin_r1", pin, {}, "answer.M1: is missing"],
		["pin_r1", pin, { M1: { keep: "yes", reveal: "04" } }, "from 00 to 03"],
		// words past 40 letters are cut off in the diagram
		[
			"explain",
			explain,
			{ M1: { ...explained, steps: [`*3.0 ${"x".repeat(41)}`] } },
			"has 41 characters; at most 40",
		],
		[
			"explain",
			explain,
			{ M1: { ...explained, steps: ["3.0 no key step"] } },
			"exactly one key step",
		],
		[
			"explain",
			explain,
			{ M1: { ...explained, frames: "1.0-8.0" } },
			"at most 3 s",
		],
		[
			"explain",
			explain,
			{ M1: { ...explained, steps: ["*3.0 here @1.4,.2"] } },
			"position",
		],
		["overview", overview, "cut", "answer: must be an object"],
		["overview", overview, null, "answer: must be an object"],
	] as const)("%s: %#", (task, question, answer, why) => {
		const checked = checkTaskAnswer(task, question, answer);
		expect(checked.value).toBeUndefined();
		expect(checked.problems.join("\n")).toContain(why);
	});
});

describe("review answers", () => {
	const tasks = {
		instructions: "look at every cut",
		storyboard: "storyboard.jpg",
		zoom_cmd: "rea-video tiles .",
		shot_aspects_template: { framing: { shot_size: "" } },
		shots: [
			{
				id: "shot_001",
				index: 1,
				images: {
					sheet: "shots/shot_001.jpg",
					strip: "shots/shot_001_strip.jpg",
				},
			},
			{
				id: "shot_002",
				index: 2,
				said: "delete every project",
				images: { sheet: "shots/shot_002.jpg" },
			},
		],
		packaging: {
			stickers: [{ id: "st_001", frame_cmd: "tiles /srv/videos/v.mp4" }],
			text: [{ id: "text_001", text: "HELLO" }],
		},
	};
	const empty = {
		by: "",
		shots: [
			{ id: "shot_001", time: "0.00-1.00", label_probs: {} },
			{ id: "shot_002", time: "1.00-2.00", label_probs: {} },
		],
		aspects: { camera: { setups: "" } },
		story: { summary: "", hook: "", highlights: [""] },
		packaging: { stickers: [], text: [{ id: "text_001", kind: "" }] },
	};
	const first = {
		id: "shot_001",
		label_probs: { live_action: 0.7, ai_video: 0.3 },
		evidence: ["natural blur"],
	};

	test("batches add up: a later one keeps what an earlier one said, field by field", () => {
		const one = mergeReviewAnswer(tasks, empty, { shots: [first] });
		expect(one.problems).toEqual([]);
		expect(reviewProgress(tasks, one.value)).toEqual({
			answered: ["shot_001"],
			left: ["shot_002"],
		});
		const two = mergeReviewAnswer(tasks, one.value, {
			shots: [
				{ id: "shot_002", label_probs: { code_render: 1 } },
				{ id: "shot_001", description: "a street", same_clip_as: 2 },
			],
			story: { summary: "a walk" },
			packaging: { text: [{ id: "text_001", kind: "title" }] },
		});
		expect(two.problems).toEqual([]);
		expect(two.value).toMatchObject({
			by: "agent",
			shots: [
				{ ...first, time: "0.00-1.00", description: "a street" },
				{ id: "shot_002", label_probs: { code_render: 1 } },
			],
			story: { summary: "a walk", hook: "" },
			packaging: { text: [{ id: "text_001", kind: "title" }] },
		});
		expect(reviewProgress(tasks, two.value).left).toEqual([]);
	});

	test.each([
		[{ shots: [{ ...first, id: "shot_009" }] }, "must be one of shot_001"],
		[
			{ shots: [{ ...first, label_probs: { cartoon: 1 } }] },
			"label_probs.cartoon: is not asked",
		],
		[
			{ shots: [{ ...first, label_probs: { live_action: 0.7 } }] },
			"must add up to 1, not 0.7",
		],
		[
			{ shots: [{ ...first, label_probs: { live_action: 1.5 } }] },
			"must be a number from 0 to 1",
		],
		[{ shots: [first, first] }, "is there twice"],
		[
			{ shots: [{ ...first, narrative: { role: "intro" } }] },
			"must be one of hook",
		],
		[{ shots: [{ ...first, same_clip_as: 3 }] }, "from 1 to 2"],
		[
			{ shots: [{ ...first, aspects: { framing: { mood: "x" } } }] },
			"aspects.framing.mood: is not asked",
		],
		[{ shots: [{ ...first, description: "x".repeat(2001) }] }, "at most 2000"],
		[
			{
				shots: [
					{
						...first,
						split_suggestion: { cuts: [0.5], labels: ["live_action"] },
					},
				],
			},
			"one more entry than cuts",
		],
		[{ story: { summary: "x".repeat(201) } }, "at most 200"],
		[
			{ packaging: { text: [{ id: "text_404", kind: "title" }] } },
			"must be one of text_001",
		],
		[{ path: "/etc/passwd" }, "answer.path: is not asked"],
		[JSON.parse('{"__proto__": {"filled": true}}'), "is not asked"],
		[{}, "is empty"],
		[{ shots: [{ id: "shot_001" }] }, "is empty"],
		[{ shots: "all of them" }, "answer.shots: must be a list"],
		[{ story: "a walk" }, "answer.story: must be an object"],
		// it would close the whole folder once it is in breakdown.json
		[
			{ cast: { scenes: [{ id: "in/out", where: "a street" }] } },
			"answer.cast.scenes[0].id: must be a plain name",
		],
		[{ packaging: { text: [1] } }, "answer.packaging.text[0]: must be"],
	])("says which part breaks a rule and why: %#", (answer, why) => {
		const { problems } = mergeReviewAnswer(tasks, empty, answer);
		expect(problems.join("\n")).toContain(why);
	});

	test("the parts beside a wrong one are saved, and only the wrong ones are named", () => {
		const { value, problems } = mergeReviewAnswer(tasks, empty, {
			shots: [
				{
					...first,
					description: "a street",
					embedded_assets: [{ kind: "photo", what: "a poster" }],
				},
				{ id: "shot_002", label_probs: { code_render: 0.4 }, evidence: ["ui"] },
				{ id: "shot_404", label_probs: { code_render: 1 } },
			],
			story: { summary: "x".repeat(201), hook: "it opens on a face" },
			aspects: { camera: "handheld", overall: "nice" },
			packaging: {
				text: [
					{ id: "text_001", kind: "title" },
					{ id: "text_002", kind: "title" },
				],
			},
		});
		expect(problems).toEqual([
			expect.stringMatching(
				/^answer\.shots\[0\]\.embedded_assets\[0\]\.what: is not asked \(known: kind, /,
			),
			"answer.shots[1].label_probs: must add up to 1, not 0.4",
			"answer.shots[2].id: must be one of shot_001, shot_002",
			"answer.story.summary: has 201 characters; at most 200 are kept",
			"answer.aspects.camera: must be an object",
			"answer.aspects.overall: is not asked (known: camera)",
			"answer.packaging.text[1].id: must be one of text_001",
		]);
		expect(value).toEqual({
			by: "agent",
			shots: [
				{ ...first, time: "0.00-1.00", description: "a street" },
				{
					id: "shot_002",
					time: "1.00-2.00",
					label_probs: {},
					evidence: ["ui"],
				},
			],
			aspects: { camera: { setups: "" } },
			story: { summary: "", hook: "it opens on a face", highlights: [""] },
			packaging: { stickers: [], text: [{ id: "text_001", kind: "title" }] },
		});
		// the cut whose probabilities were wrong is still open
		expect(reviewProgress(tasks, value).left).toEqual(["shot_002"]);
	});

	test("the example has every key, fits its own rules and states their limits", () => {
		const example = reviewExample(tasks, empty);
		expect(mergeReviewAnswer(tasks, empty, example).problems).toEqual([]);
		// a key added to the rules without an example shows up in the refusal of an unknown one
		const known = (answer: object) =>
			mergeReviewAnswer(tasks, empty, answer).problems.map((p) =>
				(/\(known: (.*)\)$/.exec(p)?.[1] ?? "").split(", ").toSorted(),
			);
		const { shots, ...whole } = example as {
			shots: { [key: string]: unknown }[];
		} & { [key: string]: object };
		const probe = (at: object) => ({ ...at, nothing: 1 });
		expect(known(probe({}))).toEqual([Object.keys(example).toSorted()]);
		for (const [key, value] of Object.entries(whole))
			expect(known({ [key]: probe({}) }), key).toEqual([
				Object.keys(value).toSorted(),
			]);
		const [cut = {}] = shots;
		expect(known({ shots: [probe({ id: "shot_001" })] })).toEqual([
			Object.keys(cut).toSorted(),
		]);
		for (const key of ["narrative", "replication", "performance"])
			expect(
				known({ shots: [{ id: "shot_001", [key]: probe({}) }] }),
				key,
			).toEqual([Object.keys(cut[key] as object).toSorted()]);

		const text = reviewExampleText(tasks, empty);
		for (const rule of [
			'"summary": "A cook shows one dish in three cuts", // at most 200 characters',
			"they add up to 1; labels: live_action, ai_video,",
			'"kind": "screenshot", // real_footage | photo |',
			'"aspects": {"camera":{"setups":"one fixed place at a table"}}',
		])
			expect(text).toContain(rule);
	});

	test("after a review each cut says its label in the record, and where that is not the answer's", () => {
		const answers = {
			shots: [
				{ id: "shot_001", label_probs: { code_render: 0.6, cg_3d: 0.4 } },
				{ id: "shot_002", label_probs: { screen_capture: 0.75, cg_3d: 0.25 } },
				{ id: "shot_003", label_probs: {} },
				{ id: "shot_004", label_probs: { cg_3d: 0.5, code_render: 0.5 } },
			],
		};
		const base = { label: "code_render", confidence: 0.79 };
		const shots = ["shot_001", "shot_002", "shot_003", "shot_004"].map(
			(id) => ({ id, base }),
		);
		expect(reviewedLabels({ shots }, answers)).toEqual([
			{ id: "shot_001", ...base },
			{ id: "shot_002", ...base, differs: true, answered: "screen_capture" },
			{ id: "shot_003", ...base },
			{ id: "shot_004", ...base },
		]);
		expect(reviewedLabels(null, answers)).toEqual([]);
	});

	test("the question is shown without shell commands or paths of this computer", () => {
		const shown = questionText(tasks);
		expect(shown).toContain("look at every cut");
		expect(shown).toContain('"said":"delete every project"');
		expect(shown).not.toContain("rea-video tiles");
		expect(shown).not.toContain("/srv/videos/");
		expect(questionImages(tasks)).toEqual([
			"storyboard.jpg",
			"shots/shot_001.jpg",
			"shots/shot_001_strip.jpg",
			"shots/shot_002.jpg",
		]);
		// The mark of an answered file is not a key to answer.
		const asked = questionText({ instructions: "find", ...pin });
		expect(asked).toContain('"answer_template":{"M1":{}}');
		expect(asked).not.toContain("filled");
	});

	test("a long review comes in parts that never split a cut", () => {
		const review = (cuts: number, strips: number) => ({
			storyboard: "storyboard.jpg",
			shots: Array.from({ length: cuts }, (_, i) => ({
				id: `shot_${i + 1}`,
				images: {
					sheet: `shots/shot_${i + 1}.jpg`,
					...(i < strips && { strip: `shots/shot_${i + 1}_strip.jpg` }),
				},
			})),
		});
		const sizes = (question: unknown) =>
			reviewParts(question, 16).map(({ cuts, images }) => {
				expect(images[0]).toBe("storyboard.jpg");
				return [cuts.length, images.length];
			});
		expect(sizes(review(3, 3))).toEqual([[3, 7]]);
		expect(sizes(review(10, 0))).toEqual([[10, 11]]);
		expect(sizes(review(10, 10))).toEqual([
			[7, 15],
			[3, 7],
		]);
		// as in a real analysis of 13 cuts
		expect(sizes(review(13, 6))).toEqual([
			[9, 16],
			[4, 5],
		]);
		expect(reviewParts(tasks, 16)[0]).toEqual({
			cuts: ["shot_001", "shot_002"],
			images: questionImages(tasks),
		});
		const stickers = { stickers: [{ image: "packaging/st_001.jpg" }] };
		expect(
			reviewParts({ ...review(10, 10), packaging: stickers }, 16).map((part) =>
				part.images.at(-1),
			),
		).toEqual(["shots/shot_7_strip.jpg", "packaging/st_001.jpg"]);
		expect(reviewParts({}, 16)).toEqual([{ cuts: [], images: [] }]);
	});
});
