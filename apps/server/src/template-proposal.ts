// 구성 제안 (glossary, #2542): the chat of an 분석 프로젝트 proposes a 레퍼런스 템플릿 with `template_propose`, the daemon
// checks that the template can be made and keeps what it would be made from in the conversation's Pi journal, and only a
// person's 「템플릿 만들기」 (template-make.ts) installs it. Nothing here writes a file outside the journal.
import { createHash, randomUUID } from "node:crypto";
import type {
	SessionManager,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Json } from "@fishcut/core/kernel";
import type { PiTemplateProposal } from "@fishcut/core/protocol";
import type { AnalysisRecord } from "@fishcut/core/providers";
import {
	STEP_DEVICES,
	STEP_ROLES,
	type StepWord,
} from "@fishcut/core/templates";
import {
	buildReferenceTemplate,
	fullAnalysisArgs,
	JUDGEMENT_LIMITS,
	parseJudgement,
	REFERENCE_TEMPLATE_BASES,
	type ReferenceSource,
	type ReferenceTemplate,
	ReferenceTemplateError,
	referenceSource,
	type TemplateJudgement,
} from "@fishcut/core/templates/reference-template";
import Type from "typebox";
import { ToolFailure, tool } from "./pi-tool.ts";
import type { Project } from "./project.ts";
import { referenceRecord } from "./reference-record.ts";
import { skillNameTaken } from "./skill-install.ts";

/** Journal entry of a proposal: its data is a `StoredProposal`. Pi never sends a `custom` entry to the model. */
export const PROPOSAL_ENTRY = "fishcut-template-proposal";
/** Journal entry left when the person made the template; its `details.id` is the proposal's. */
export const MADE_ENTRY = "fishcut-template-made";

/** What the template is made from, besides the analysis itself. */
interface ProposalInput {
	readonly reference_id: string;
	readonly frame: string;
	readonly name: string;
	readonly judgement: TemplateJudgement;
}

export interface StoredProposal extends ProposalInput {
	readonly id: string;
	/** Where each step of `judgement.structure` lies in the reference, in the same order. */
	readonly times: readonly {
		readonly start_us: number;
		readonly end_us: number;
	}[];
	/** The video's own words and link that the skill will hold. */
	readonly source: ReferenceTemplate["source"];
	/** Fingerprint of the 분석 기록 and the source it was checked against. */
	readonly read_from: string;
}

/** The analysis a template is made from as it is now, with its fingerprint. */
export function templateReading(
	project: Pick<Project, "doc" | "dir">,
	referenceId: string,
): {
	readonly record: AnalysisRecord;
	readonly source: ReferenceSource;
	readonly read_from: string;
} {
	const { asset, record } = referenceRecord(project, referenceId);
	const source = referenceSource(asset);
	return {
		record,
		source,
		read_from: createHash("sha256")
			.update(JSON.stringify([record, source]))
			.digest("hex"),
	};
}

/** The template of a proposal: the same call when it is proposed and when it is made. */
export const templateOf = (
	{ frame, name, judgement }: Omit<ProposalInput, "reference_id">,
	{
		record,
		source,
	}: Pick<ReturnType<typeof templateReading>, "record" | "source">,
): ReferenceTemplate =>
	buildReferenceTemplate({ record, base: frame, name, judgement, source });

const badCuts = (message: string) => new ToolFailure("bad_cuts", message);

/** Each step's part of the video, from the cuts of the record: a time the model wrote is never taken. */
function stepTimes(
	shots: AnalysisRecord["shots"],
	cuts: readonly (readonly number[])[],
	steps: number,
): StoredProposal["times"] {
	if (cuts.length !== steps)
		throw badCuts(
			`cuts needs one [first cut, last cut] for each of the ${steps} steps of judgement.structure; it has ${cuts.length}.`,
		);
	let before = 0;
	return cuts.map(([first, last], i) => {
		const from = shots.findIndex((shot) => shot.index === first);
		const to = shots.findIndex((shot) => shot.index === last);
		const start = shots[from];
		const end = shots[to];
		if (!start || !end)
			throw badCuts(
				`cuts[${i}] names a cut the 분석 기록 does not have; its cuts are numbered ${shots[0]?.index} to ${shots.at(-1)?.index}.`,
			);
		if (to < from) throw badCuts(`cuts[${i}] ends before it starts.`);
		if (from < before)
			throw badCuts(
				`cuts[${i}] starts before the step ahead of it ends; the steps follow the video.`,
			);
		before = to;
		return { start_us: start.start_us, end_us: end.end_us };
	});
}

type Branch = ReturnType<SessionManager["getBranch"]>;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A journal is a file on disk: an entry of another shape is no proposal. The 판단 칸 have one reader. */
function isStored(value: unknown): value is StoredProposal {
	if (!isObject(value) || !isObject(value.source)) return false;
	const { times, source } = value;
	let steps: number;
	try {
		steps = parseJudgement(value.judgement).structure.length;
	} catch {
		return false;
	}
	return (
		["id", "reference_id", "frame", "name", "read_from"].every(
			(key) => typeof value[key] === "string",
		) &&
		Object.entries(source).every(
			([key, text]) =>
				["url", "title", "channel"].includes(key) && typeof text === "string",
		) &&
		Array.isArray(times) &&
		times.length === steps &&
		times.every(
			(t) =>
				isObject(t) &&
				Number.isSafeInteger(t.start_us) &&
				Number.isSafeInteger(t.end_us),
		)
	);
}

/** The last proposal of a conversation, and whether the person made the template from it. */
export function lastProposal(
	branch: Branch,
): { readonly proposal: StoredProposal; readonly made: boolean } | undefined {
	const at = branch.findLastIndex(
		(row) => row.type === "custom" && row.customType === PROPOSAL_ENTRY,
	);
	const row = branch[at];
	if (row?.type !== "custom" || !isStored(row.data)) return undefined;
	const proposal = row.data;
	return {
		proposal,
		made: branch
			.slice(at + 1)
			.some(
				(later) =>
					later.type === "custom_message" &&
					later.customType === MADE_ENTRY &&
					isObject(later.details) &&
					later.details.id === proposal.id,
			),
	};
}

/** What the screen and the terminal show of it: everything free that the skill will hold. */
export function shownProposal(branch: Branch): PiTemplateProposal | undefined {
	const last = lastProposal(branch);
	if (!last) return undefined;
	const { id, name, frame, times, judgement, source } = last.proposal;
	const { structure, assets = [], ...texts } = judgement;
	return {
		id,
		name,
		frame,
		...texts,
		assets,
		source,
		steps: structure.map(({ label, rule }, i) => ({
			start_us: times[i]?.start_us ?? 0,
			end_us: times[i]?.end_us ?? 0,
			label,
			rule,
		})),
		...(last.made ? { made: true } : {}),
	};
}

/** What the agent of an 분석 프로젝트 is told about its work, beside the production skill. */
export const ANALYSIS_GUIDE =
	"This project holds one reference video, to make a reusable template from it; no video is produced here. If the project has no reference yet, download the link the user gave. Run its full analysis, starting with reference_questions step survey and ending with step review, then tell the user in a few lines what structure you read and call template_propose. Fishcut shows the person the steps and every text of the proposal with a button, and only the person makes the template, by pressing it. Never say a template is made or installed because you proposed it. When the user asks for a change, propose again.";

const oneOf = (ids: readonly string[], description?: string) =>
	Type.Unsafe<string>(
		Type.Union(
			ids.map((id) => Type.Literal(id)),
			description === undefined ? {} : { description },
		),
	);
const idsOf = (list: readonly StepWord[]) => list.map(({ id }) => id);
const words = (list: readonly StepWord[]) =>
	list.map(({ id, term }) => `${id} (${term})`).join(", ");
const line = (description: string) =>
	Type.String({ minLength: 1, maxLength: 1000, description });
const upTo = (max: number) => `one plain line, at most ${max} characters`;
const L = JUDGEMENT_LIMITS;

export function templateProposeTool(
	project: Project,
	dataDir: string,
	isOpen: () => boolean,
	keep: (proposal: StoredProposal) => Promise<void>,
): ToolDefinition {
	return tool(
		"template_propose",
		"Propose a template",
		"Propose the template this conversation's reference video becomes, once its analysis and the review of its cuts are done. Fishcut checks that the template can be made and shows the person the steps with a button; pressing it is the only way the template is made and installed. A new proposal replaces the last one. Describe everything in your own words in the user's language: a text that repeats the video's own words is refused.",
		{
			reference_id: Type.String({
				minLength: 1,
				maxLength: 128,
				description: "The reference, from fishcut_cli reference list",
			}),
			frame: oneOf(
				REFERENCE_TEMPLATE_BASES,
				"The bundled screen frame closest to the reference",
			),
			name: Type.String({
				minLength: 1,
				maxLength: 64,
				description:
					"Name of the new skill: lowercase letters, digits and single hyphens. A name that is already installed is refused.",
			}),
			judgement: Type.Object(
				{
					label: line(`Name shown for the template, ${upTo(L.label)}`),
					summary: line(`The content rule of the template, ${upTo(L.summary)}`),
					card_summary: line(
						`The line of the template card, ${upTo(L.card_summary)}`,
					),
					language: Type.Optional(
						line("Language the videos are spoken in, such as ko or en"),
					),
					structure: Type.Array(
						Type.Object(
							{
								role: oneOf(idsOf(STEP_ROLES), words(STEP_ROLES)),
								devices: Type.Optional(
									Type.Array(oneOf(idsOf(STEP_DEVICES)), {
										description: words(STEP_DEVICES),
									}),
								),
								label: line(`What the step is, ${upTo(L.step_label)}`),
								rule: line(
									`What a video of this template does in the step, ${upTo(L.step_rule)}`,
								),
							},
							{ additionalProperties: false },
						),
						{ minItems: 1, maxItems: L.steps },
					),
					tone: Type.Array(
						line(`One rule for how it is spoken, ${upTo(L.tone)}`),
						{ minItems: 1, maxItems: L.tones },
					),
					assets: Type.Optional(
						Type.Array(
							Type.Object(
								{
									use: line(`For which line, ${upTo(L.asset_use)}`),
									prefer: line(`What to show, ${upTo(L.asset_prefer)}`),
								},
								{ additionalProperties: false },
							),
							{ maxItems: L.assets },
						),
					),
				},
				{ additionalProperties: false },
			),
			cuts: Type.Array(
				// not Type.Integer: Pi would cut 1.6, a time, down to cut 1
				Type.Array(Type.Number(), { minItems: 2, maxItems: 2 }),
				{
					minItems: 1,
					maxItems: L.steps,
					description:
						"[first cut, last cut] of each step of judgement.structure, in the same order, by the `index` of the cuts in the analysis record. Fishcut takes the times from the record.",
				},
			),
		},
		async (
			{ reference_id, frame, name, judgement: given, cuts },
			signal,
		): Promise<Json> => {
			if (!isOpen())
				throw new ToolFailure("project_closed", "This project is closed.");
			if (skillNameTaken(dataDir, name))
				throw new ToolFailure(
					"name_taken",
					"A skill with this name is already installed and is never replaced. Choose another name.",
				);
			const { record, source, read_from } = templateReading(
				project,
				reference_id,
			);
			let judgement: TemplateJudgement;
			let made: ReferenceTemplate;
			try {
				judgement = parseJudgement(given);
				made = templateOf({ frame, name, judgement }, { record, source });
			} catch (error) {
				if (!(error instanceof ReferenceTemplateError)) throw error;
				throw new ToolFailure("template_refused", error.message);
			}
			const times = stepTimes(record.shots, cuts, judgement.structure.length);
			const { speech, unreviewed } = made.unread;
			if (speech || unreviewed > 0)
				return {
					ok: false,
					code: "not_read_yet",
					message: [
						"Nothing was proposed.",
						...(speech
							? [
									"The speech was not transcribed: make the call in next first; it replaces the analysis, so review the cuts after it.",
								]
							: []),
						...(unreviewed > 0
							? [
									`${unreviewed} of ${record.shots.length} cuts need a review and nobody looked at them: read their questions with reference_questions, step review, and answer them with reference_answer.`,
								]
							: []),
						"Then propose again.",
					].join(" "),
					// a call of this chat's own tools: preparing and answering a review by hand is for an agent at a shell
					next: speech
						? { tool: "fishcut_cli", argv: fullAnalysisArgs(reference_id) }
						: { tool: "reference_questions", reference_id, step: "review" },
				};
			signal?.throwIfAborted();
			const proposal: StoredProposal = {
				id: randomUUID(),
				reference_id,
				frame,
				name,
				judgement,
				times,
				source: made.source,
				read_from,
			};
			await keep(proposal);
			return {
				ok: true,
				name,
				steps: times.map((t, i) => ({
					...t,
					label: judgement.structure[i]?.label ?? "",
				})),
				not_carried: made.not_carried.map((m) => ({ ...m })),
				unread: { ...made.unread },
				note: "The person now sees these steps and every text of the proposal with the button that makes the template. It is not made yet. Tell them what will not carry over when it matters.",
			};
		},
	);
}
