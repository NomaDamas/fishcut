// `references/cuts.md` of a 레퍼런스 템플릿 (glossary, #2540): for every cut of the reference how it was made, how it
// was framed and held, how long it lasts, and the Fishcut way to make such a cut. The 분석 기록's labels come from a
// reading of a third party's video, so only words of the closed lists below are written; anything else is `unknown`.
// Every Fishcut command and job named here exists (`fishcut commands`, `fishcut jobs --types`, the CLI help).
// Pure: no files, processes or documents.
import type {
	RecordEditPointType,
	RecordShot,
} from "../providers/reference/analysis-record.ts";
import {
	guessOf,
	type OpenReading,
	readCut,
} from "../providers/reference/cut-reading.ts";

const UNKNOWN = "unknown";

const HELD_STILL =
	"A still (job `visual_search.fetch` or `image.generate`) on the screen track";

/**
 * rea-video's production kinds (rea_video/classify.py LABELS, 제작 방식 in the glossary): the name in the skill, the one
 * on the screen, and how Fishcut makes such a cut.
 */
export const CUT_KINDS: ReadonlyMap<
	string,
	{ readonly name: string; readonly label: string; readonly way: string }
> = new Map([
	[
		"live_action",
		{
			name: "live action",
			label: "실사",
			way: "Film it and put the clip on the screen track (`asset.add`, `segment.add`), or look for free stock video (`fishcut visual-search <query>`, then job `visual_search.fetch`).",
		},
	],
	[
		"ai_video",
		{
			name: "AI-generated video",
			label: "AI 영상",
			way: "Job `video.generate` (paid: ask the person first).",
		},
	],
	[
		"avatar",
		{
			name: "AI avatar, talking head",
			label: "AI 아바타",
			way: "Fishcut has no avatar generator: film a speaker, or job `video.generate` (paid: ask the person first).",
		},
	],
	[
		"cg_3d",
		{
			name: "3D render",
			label: "3D",
			way: "Build the cut with the 3D kit (`fishcut 3d list`, `fishcut 3d render`).",
		},
	],
	[
		"code_render",
		{
			name: "code or template render",
			label: "코드 화면",
			way: "A HyperFrames composition (`fishcut hf`).",
		},
	],
	[
		"screen_capture",
		{
			name: "screen recording or screenshot",
			label: "화면 녹화",
			way: "Record or capture your own screen and put the file on the screen track.",
		},
	],
	[
		"still_motion",
		{
			name: "still picture with pan or zoom",
			label: "움직이는 사진",
			way: `${HELD_STILL}, moved with \`keyframe.set\`.`,
		},
	],
	[
		"static_hold",
		{
			name: "still picture held",
			label: "멈춘 사진",
			way: `${HELD_STILL} for the cut's length.`,
		},
	],
	[
		"anim_2d",
		{
			name: "2D animation",
			label: "2D 애니메이션",
			way: "A HyperFrames composition (`fishcut hf`).",
		},
	],
	[
		"stop_motion",
		{
			name: "stop motion",
			label: "스톱 모션",
			way: "Photograph the steps and put the photos one after another on the screen track.",
		},
	],
	[
		"film_footage",
		{
			name: "film or broadcast footage",
			label: "영화, 방송 화면",
			way: "Do not reuse the reference's footage: use footage you have the right to use (`fishcut visual-search <query>`).",
		},
	],
]);

const UNDECIDED_WAY =
	"The analysis did not say: choose after looking at your own footage and pictures.";

const DECIDERS = new Map([
	["deterministic", "code"],
	["vlm", "image model"],
	["fused", "image model and code"],
	["fused_agent", "agent and code"],
	["agent", "agent"],
	["user", "person"],
	["person", "person"],
	["human", "person"],
	["review", "person"],
	["evidence", "detector"],
]);

const NO_RECIPE: Readonly<Record<OpenReading, string>> = {
	unreviewed:
		"No recipe: nobody reviewed this cut and its kind is a guess. Choose after looking at your own footage and pictures.",
	doubted:
		"No recipe: an image model looked and the reading is still in doubt, with no answer from an agent or a person. Choose after looking at your own footage and pictures.",
	unsure:
		"No recipe: an agent answered and its answer does not settle what this cut is. Choose after looking at your own footage and pictures.",
	survey:
		"No recipe: only a survey look saw this cut, and the tools' own reading does not confirm it. Choose after looking at your own footage and pictures.",
	generated:
		"No recipe: the tools do not confirm the answer on whether an AI generated this cut, and looking at the picture does not settle that. Choose after looking at your own footage and pictures.",
};

const share = (value: number | null) =>
	value !== null && value >= 0 && value <= 1 ? value.toFixed(2) : UNKNOWN;

/** Each word as rea-video writes it (English or Chinese) -> the word of the table. */
const closed = (pairs: readonly (readonly [string, ...string[]])[]) =>
	new Map(
		pairs.flatMap(([word, ...also]) =>
			[word, ...also].map((w) => [w, word] as const),
		),
	);

const SIZES = closed([
	["extreme close-up", "大特写"],
	["close-up", "特写"],
	["medium close-up", "近景"],
	["medium shot", "中景", "medium"],
	["full shot", "全景"],
	["wide shot", "远景", "wide"],
]);
const ANGLES = closed([
	["eye level", "平视"],
	["slightly high angle", "略俯拍"],
	["high angle", "俯拍"],
	["top-down", "顶拍"],
	["slightly low angle", "略仰拍"],
	["low angle", "仰拍"],
]);
const SUBJECTS = closed([["face"], ["focus"], ["frame"], ["product"]]);
const POSITIONS = closed([
	["centred", "居中"],
	["left of centre", "偏左", "left"],
	["right of centre", "偏右", "right"],
]);
const SUPPORTS = closed([["handheld"], ["moving"], ["fixed"]]);
const MOVES = closed([
	["push-in", "推"],
	["pull-out", "拉"],
	["pan or track", "pan / track", "摇/移", "pan"],
	["zoom"],
	["static", "固定"],
	["static", "static_with_subject_motion", "planar_zoom_pan"],
	["moving", "smooth_move"],
	["handheld", "handheld_like"],
]);

const word = (list: ReadonlyMap<string, string>, value: string | null) =>
	(value === null ? undefined : list.get(value.toLowerCase())) ?? UNKNOWN;

const secondsText = (us: number) => (us / 1e6).toFixed(2);

// The words of an 편집점, in the order they are counted. `transition`: a 전환, which blends two cuts and which
// Fishcut does not draw yet (`segment.set_transition` only keeps a CapCut entry). A whip pan is a camera movement.
interface EditWords {
	readonly one: string;
	readonly many: string;
	readonly transition?: true;
}
const blend = (name: string): EditWords => ({
	one: `${name} transition`,
	many: `${name} transitions`,
	transition: true,
});
const CAMERA = "(a camera movement, not a transition)";
const EDIT_WORDS = new Map<RecordEditPointType, EditWords>([
	["cut", { one: "hard cut", many: "hard cuts" }],
	["jump_cut", { one: "jump cut", many: "jump cuts" }],
	["match_cut", { one: "match cut", many: "match cuts" }],
	["fade", blend("fade")],
	["flash", blend("flash")],
	["dissolve", blend("dissolve")],
	["wipe", blend("wipe")],
	["slide", blend("slide")],
	["zoom", blend("zoom")],
	["spin", blend("spin")],
	["blur", blend("blur")],
	["glitch", blend("glitch")],
	["shake", blend("shake")],
	["morph", blend("morph")],
	["layout_change", blend("layout change")],
	["effect", blend("other effect")],
	["whip_pan", { one: `whip pan ${CAMERA}`, many: `whip pans ${CAMERA}` }],
]);

/**
 * The 편집점 between the cuts, counted in words of this table only: "10 hard cuts, 2 blur transitions". `said` is how
 * many the record says anything about; `unknown` counts the others once any is said.
 */
export function editPoints(shots: readonly RecordShot[]): {
	readonly text: string;
	readonly said: number;
	readonly transitions: number;
	readonly unknown: number;
} {
	const between = shots.slice(1);
	const types = between.map((shot) => shot.edit_point?.type);
	const said = types.filter((type) => type !== undefined).length;
	let known = 0;
	let transitions = 0;
	const parts: string[] = [];
	for (const [type, words] of EDIT_WORDS) {
		const count = types.filter((t) => t === type).length;
		if (count === 0) continue;
		known += count;
		if (words.transition) transitions += count;
		parts.push(`${count} ${count === 1 ? words.one : words.many}`);
	}
	const unknown = said > 0 ? between.length - known : 0;
	if (unknown > 0) parts.push(`${unknown} of an unknown kind`);
	return { text: parts.join(", "), said, transitions, unknown };
}

/** The table's cell for how the picture changes into the cut at `i`; a plain cut takes no time to give. */
function editCell(shot: RecordShot, i: number): string {
	if (i === 0) return "-";
	const point = shot.edit_point;
	const words = point && EDIT_WORDS.get(point.type);
	if (!point || !words) return UNKNOWN;
	const length = point.end_us - point.start_us;
	return length > 0 ? `${words.one}, ${secondsText(length)} s` : words.one;
}

/** Rows the table holds at most, so the file stays well under what a skill file may be (256 KiB). */
export const MAX_CUT_ROWS = 300;

export function cutTable(shots: readonly RecordShot[]): string {
	const rows = shots.slice(0, MAX_CUT_ROWS).map((shot, i) => {
		const reading = readCut(shot);
		const kind = CUT_KINDS.get(reading.kind ?? "");
		const guess = guessOf(shot);
		const { instead } = reading;
		const alone = instead
			? ` (the tools alone: ${CUT_KINDS.get(instead.kind ?? "")?.name ?? UNKNOWN} ${share(instead.confidence)})`
			: "";
		return `| ${[
			i + 1,
			secondsText(shot.start_us),
			secondsText(shot.end_us - shot.start_us),
			`${kind ? `${kind.name}${guess ? ` (${guess} guess)` : ""}` : UNKNOWN}${alone}`,
			share(reading.confidence),
			word(DECIDERS, reading.decided_by),
			word(SIZES, shot.framing.shot_size),
			word(ANGLES, shot.framing.camera_angle),
			word(SUBJECTS, shot.framing.subject),
			word(POSITIONS, shot.framing.position),
			word(SUPPORTS, shot.camera.support),
			word(MOVES, shot.camera.move ?? shot.camera.motion),
			editCell(shot, i),
			reading.open ? NO_RECIPE[reading.open] : (kind?.way ?? UNDECIDED_WAY),
		].join(" | ")} |`;
	});
	return [
		"# Cuts of the reference",
		"",
		"How one reference video was cut, as its analysis read it. It describes that video, not a rule every cut must follow. `unknown` means the analysis did not say, or said a word this table does not know.",
		"",
		"A kind marked `unreviewed guess` comes from measurements of the pixels and nobody looked at that cut. One marked `unsettled guess` was looked at and what it is still is not settled. Follow neither, and start no paid job for them.",
		"",
		"`the tools alone` after a kind: what the tools read by themselves, where the agent's review was clear and says otherwise; the row follows the review.",
		"",
		"`edit point in` is how the picture changes into the cut. Fishcut draws no transitions yet, so a transition is written down and not made. A whip pan is a movement of the camera inside the picture.",
		"",
		"| cut | start s | length s | made as | confidence | decided by | framing | angle | subject | position | camera | movement | edit point in | in Fishcut |",
		"|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
		...rows,
		...(shots.length > MAX_CUT_ROWS
			? ["", `${shots.length - MAX_CUT_ROWS} more cuts are left out.`]
			: []),
		"",
	].join("\n");
}
