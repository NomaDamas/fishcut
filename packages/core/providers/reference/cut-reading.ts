// What a 분석 기록 (analysis-record.ts) says one cut is made of, from whom, and whether that is settled (#2540).
// rea-video mixes the answer of whoever looked at a cut into `production.kind`, so a reader of that field alone does
// not see what the answer said. The 레퍼런스 템플릿's cut table, the 재현 초안, `reference record` and the 살펴본 컷 of an
// analysis read a cut here.
// Pure: no files, processes or documents.
import { CLEAR_READING, type RecordShot } from "./analysis-record.ts";

// `decided_by` by who looked at the picture; `deterministic` is pixel measurements only. A `fused` cut may also
// hold an agent's answer, which `production.answered` and `production.look` say.
const BY_IMAGE_MODEL = ["vlm", "fused"];
const BY_AGENT_OR_PERSON = [
	"fused_agent",
	"agent",
	"user",
	"person",
	"human",
	"review",
];
const LOOKED = new Set([...BY_IMAGE_MODEL, ...BY_AGENT_OR_PERSON]);

const BY_PERSON = ["user", "person", "human", "review"];
/** An agent whose own first kind is under this has not said what the cut is, even where the tools agree with it. */
const AGENT_FLOOR = 0.5;

const decider = (shot: RecordShot) =>
	shot.production.decided_by?.toLowerCase() ?? "";

export const isReviewed = (shot: RecordShot) =>
	!shot.production.survey_only &&
	(shot.production.answered === true || LOOKED.has(decider(shot)));

/**
 * An agent or a person answered this cut. An image model alone does not count, nor a survey look alone, though both
 * leave their mark in `decided_by`; a record without `answered` is judged by `decided_by`.
 */
export const isCutAnswered = (shot: RecordShot) =>
	!shot.production.survey_only &&
	(BY_PERSON.includes(decider(shot)) ||
		(shot.production.answered ?? BY_AGENT_OR_PERSON.includes(decider(shot))));

/** Why a reading does not settle what a cut is. */
export type OpenReading =
	| "unreviewed"
	| "doubted"
	| "unsure"
	| "survey"
	| "generated";

/** What one cut is, from whom, and why that is not settled (`open`). */
export interface CutReading {
	readonly kind: string | null;
	readonly confidence: number | null;
	readonly decided_by: string | null;
	readonly open?: OpenReading;
	/** The tools' own reading, where the agent's review replaced it. */
	readonly instead?: Pick<CutReading, "kind" | "confidence">;
}

const generated = (kind: string | null) => kind === "ai_video";

// `production.kind` has the answer of whoever looked mixed in already, so it agrees with that answer by construction:
// the second opinion is the tools' own first kind. A person's correction stands. A review that says otherwise replaces
// the tools' kind only when it is clear. A survey look reads a few key frames: the tools have to say the same, and it
// replaces nothing. An image model's answer alone leaves rea-video's verdict as it is. Whether an AI made a cut is
// not any answer's to decide: rea-video follows its tools there on purpose, a picture does not settle it, and a wrong
// answer sends a person to a paid job.
export function readCut(shot: RecordShot): CutReading {
	const p = shot.production;
	// rea-video's number after a survey look alone reads near certain and says nothing
	const merged = {
		kind: p.kind,
		confidence: p.survey_only ? null : p.confidence,
		decided_by: p.decided_by,
	};
	if (BY_PERSON.includes(decider(shot))) return merged;
	const { look, tools } = p;
	const open = look?.from === "survey" ? "survey" : "unsure";
	// an agent's answer with no first kind of its own says nothing: under the floor, or a tie
	if (
		look &&
		look.from !== "vlm" &&
		(look.probability < AGENT_FLOOR || look.lead === 0)
	)
		return { ...merged, open };
	// without a tool reading nothing confirms an answer about AI
	if (
		look &&
		(tools
			? generated(look.kind) !== generated(tools.kind)
			: generated(look.kind) || generated(p.kind))
	)
		return { ...merged, open: "generated" };
	if (!look || look.from === "vlm") {
		if (p.survey_only) return { ...merged, open: "survey" };
		if (!isReviewed(shot))
			return p.needs_review !== false
				? { ...merged, open: "unreviewed" }
				: merged;
		const settled = p.answered ?? BY_AGENT_OR_PERSON.includes(decider(shot));
		return p.doubted === true && !settled
			? { ...merged, open: "doubted" }
			: merged;
	}
	if (look.from === "survey")
		return tools?.kind === look.kind
			? { ...merged, kind: tools.kind, confidence: tools.probability }
			: { ...merged, open };
	if (look.kind === (tools?.kind ?? p.kind))
		return look.kind === p.kind
			? merged
			: { ...merged, kind: look.kind, confidence: look.probability };
	return look.probability >= CLEAR_READING.probability &&
		look.lead >= CLEAR_READING.lead
		? {
				kind: look.kind,
				confidence: look.probability,
				decided_by: "agent",
				...(tools
					? { instead: { kind: tools.kind, confidence: tools.probability } }
					: {}),
			}
		: { ...merged, open };
}

/**
 * Why a cut's kind is only a guess, or undefined when the table may say how to make it, so nobody is sent to a paid
 * job on a guess. `unreviewed`: nobody looked and rea-video's review step would have someone look (or the record does
 * not say). `unsettled`: somebody looked and what it is still is not settled.
 */
export function guessOf(
	shot: RecordShot,
): "unreviewed" | "unsettled" | undefined {
	const { open } = readCut(shot);
	if (open === undefined) return undefined;
	return open === "unreviewed" ? "unreviewed" : "unsettled";
}
