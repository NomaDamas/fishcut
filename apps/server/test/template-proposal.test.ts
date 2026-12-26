// `template_propose` (#2542) by itself: what it refuses, what it keeps, and that a proposal writes no skill. The 분석 묶음 is
// made up. The daemon, the press and the restart are in apps/cli/test/template-proposal.e2e.test.ts.
import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type {
	ExtensionToolContext,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	BREAKDOWN,
	JUDGEMENT,
	ON_SCREEN,
	SOURCE,
} from "../../../packages/core/test/synthetic-analysis-record.ts";
import { Project } from "../src/project.ts";
import {
	lastProposal,
	MADE_ENTRY,
	PROPOSAL_ENTRY,
	type StoredProposal,
	shownProposal,
	templateProposeTool,
} from "../src/template-proposal.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const run of cleanups.splice(0)) run();
});

const REFERENCE = "ref";
const INPUT = {
	reference_id: REFERENCE,
	frame: "fullscreen",
	name: "question-twist",
	judgement: JUDGEMENT,
	cuts: [
		[1, 1],
		[2, 4],
		[5, 6],
	],
};

/** A project with one reference and its analysis, and the tool on it. */
function analysed(breakdown: object | undefined = BREAKDOWN) {
	const root = mkdtempSync(join(tmpdir(), "fishcut-proposal."));
	const dataDir = join(root, "data");
	const project = Project.open(
		join(root, "project"),
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "analysis", managed: true },
	);
	cleanups.push(() => {
		project.close();
		rmSync(root, { recursive: true, force: true });
	});
	const added = project.apply({
		commands: {
			type: "asset.add",
			params: {
				id: REFERENCE,
				kind: "reference",
				name: "ref",
				source: {
					root: "project",
					path: "media/ref.mp4",
					sha256: SOURCE.sha256,
				},
				props: {
					duration_us: 30_000_000,
					width: 1080,
					height: 1920,
					source_url: SOURCE.url,
				},
			},
		},
		actor: "human",
		label: "Fixture",
	});
	if (!added.ok) throw new Error(JSON.stringify(added.errors));
	const bundle = join(
		project.dir,
		"analysis/references",
		REFERENCE,
		"rea-video",
	);
	mkdirSync(bundle, { recursive: true });
	if (breakdown)
		writeFileSync(join(bundle, "breakdown.json"), JSON.stringify(breakdown));
	const kept: StoredProposal[] = [];
	const tool = templateProposeTool(
		project,
		dataDir,
		() => true,
		async (proposal) => {
			kept.push(proposal);
		},
	);
	const propose = async (over: object = {}) => {
		const { details, isError } = await tool.execute(
			"call",
			{ ...INPUT, ...over },
			undefined,
			undefined,
			{} as ExtensionToolContext,
		);
		// biome-ignore lint/suspicious/noExplicitAny: the tool's answer is JSON for the model, and the test reads it
		return { ...(details as any), isError };
	};
	return { dataDir, project, kept, tool, propose };
}

type Row = ReturnType<SessionManager["getBranch"]>[number];
const row = (value: object) => value as unknown as Row;

test("the times come from the cuts of the analysis, and a proposal installs nothing", async () => {
	const { propose, kept, dataDir } = analysed();
	const got = await propose();
	expect(got).toMatchObject({
		ok: true,
		isError: false,
		name: "question-twist",
		steps: [
			{ start_us: 0, end_us: 5_000_000, label: "질문 던지기" },
			{ start_us: 5_000_000, end_us: 20_000_000, label: "근거 쌓기" },
			{ start_us: 20_000_000, end_us: 30_000_000, label: "뒤집기" },
		],
	});
	// what does not come over is told to the agent
	expect(got.not_carried.length).toBeGreaterThan(0);
	expect(kept).toHaveLength(1);
	expect(existsSync(join(dataDir, "skills"))).toBe(false);

	const [proposal] = kept;
	if (!proposal) throw new Error("nothing was kept");
	// the cuts are for the card only
	expect(JSON.stringify(proposal)).not.toContain("cuts");
	const entry = row({
		type: "custom",
		customType: PROPOSAL_ENTRY,
		data: JSON.parse(JSON.stringify(proposal)),
	});
	const { label, summary, card_summary, tone, assets } = JUDGEMENT;
	expect(shownProposal([entry])).toEqual({
		id: proposal.id,
		name: "question-twist",
		frame: "fullscreen",
		label,
		summary,
		card_summary,
		tone,
		assets,
		source: { url: SOURCE.url },
		steps: JUDGEMENT.structure.map(({ label, rule }, i) => ({
			start_us: proposal.times[i]?.start_us ?? -1,
			end_us: proposal.times[i]?.end_us ?? -1,
			label,
			rule,
		})),
	});
	const made = row({
		type: "custom_message",
		customType: MADE_ENTRY,
		details: { id: proposal.id },
	});
	expect(shownProposal([entry, made])?.made).toBe(true);
	// a proposal after the made one is a new one
	const later = row({
		type: "custom",
		customType: PROPOSAL_ENTRY,
		data: { ...proposal, id: "later" },
	});
	expect(lastProposal([entry, made, later])).toMatchObject({
		proposal: { id: "later" },
		made: false,
	});
	for (const broken of [
		null,
		{ ...proposal, times: [] },
		{ ...proposal, judgement: { structure: [{ label: 1 }] } },
		{ ...proposal, judgement: { ...JUDGEMENT, tone: "짧게" } },
		{ ...proposal, judgement: { ...JUDGEMENT, summary: undefined } },
		{ ...proposal, judgement: { ...JUDGEMENT, more: "모르는 칸" } },
		{ ...proposal, source: undefined },
		{ ...proposal, source: { title: 1 } },
		{ ...proposal, source: { uploader: "모르는 칸" } },
	])
		expect(
			shownProposal([
				row({ type: "custom", customType: PROPOSAL_ENTRY, data: broken }),
			]),
		).toBeUndefined();
});

test("steps may share a cut, and any other cut the record does not have or that runs back is refused", async () => {
	const { propose, kept } = analysed();
	for (const [cuts, why] of [
		[
			[
				[1, 1],
				[2, 4],
			],
			"it has 2",
		],
		[
			[
				[0, 1],
				[2, 4],
				[5, 6],
			],
			"cuts[0]",
		],
		[
			[
				[1, 1],
				[2, 4],
				[5, 7],
			],
			"numbered 1 to 6",
		],
		[
			[
				[1, 1.6],
				[2, 4],
				[5, 6],
			],
			"cuts[0]",
		],
		[
			[
				[1, 1],
				[4, 2],
				[5, 6],
			],
			"cuts[1] ends before it starts",
		],
		[
			[
				[1, 3],
				[2, 4],
				[5, 6],
			],
			"cuts[1] starts before",
		],
	] as const) {
		const got = await propose({ cuts });
		expect(got, why).toMatchObject({ ok: false, code: "bad_cuts" });
		expect(got.message).toContain(why);
	}
	expect(kept).toEqual([]);
	expect(
		await propose({
			cuts: [
				[1, 3],
				[3, 3],
				[3, 6],
			],
		}),
	).toMatchObject({ ok: true });
});

test("a refusal names the field and keeps nothing", async () => {
	const { propose, kept, dataDir } = analysed();
	expect(
		await propose({ judgement: { ...JUDGEMENT, summary: ON_SCREEN[0] } }),
	).toMatchObject({
		code: "template_refused",
		message: expect.stringContaining("summary: repeats"),
	});
	expect(await propose({ name: "letterbox" })).toMatchObject({
		code: "template_refused",
		message: expect.stringContaining("name:"),
	});
	expect(await propose({ reference_id: "nobody" })).toMatchObject({
		ok: false,
		code: "not_found",
	});
	mkdirSync(join(dataDir, "skills", "question-twist"), { recursive: true });
	expect(await propose()).toMatchObject({ ok: false, code: "name_taken" });
	expect(kept).toEqual([]);

	expect(await analysed(undefined).propose()).toMatchObject({ ok: true });
	const bare = analysed(null as unknown as undefined);
	expect(await bare.propose()).toMatchObject({
		ok: false,
		code: "not_analyzed",
	});
});

test("speech that was not read and cuts nobody looked at stop a proposal; a reviewed cut that stays unsettled does not", async () => {
	const guess = {
		base: { label: "ai_video", confidence: 0.4, decided_by: "deterministic" },
		deterministic: { probs: { ai_video: 0.4, cg_3d: 0.3 } },
	};
	const shots = (over: object) =>
		BREAKDOWN.shots.map((s, i) => (i < 2 ? { ...s, ...over } : s));

	const unread = analysed({ ...BREAKDOWN, speech: {}, shots: shots(guess) });
	const got = await unread.propose();
	expect(got).toMatchObject({ ok: false, code: "not_read_yet" });
	expect(got.message).toContain("2 of 6 cuts");
	// both are calls the chat can make itself
	expect(got.next).toEqual({
		tool: "fishcut_cli",
		argv: [
			"reference",
			"analyze",
			REFERENCE,
			"--params",
			'{"model":"rea-video-analysis","full_analysis":true}',
			"--wait",
		],
	});
	expect(unread.kept).toEqual([]);

	const unreviewed = analysed({ ...BREAKDOWN, shots: shots(guess) });
	const two = await unreviewed.propose();
	expect(two).toMatchObject({ ok: false, code: "not_read_yet" });
	expect(two.next).toEqual({
		tool: "reference_questions",
		reference_id: REFERENCE,
		step: "review",
	});

	// an agent looked and its answer is close to even
	const unsettled = analysed({
		...BREAKDOWN,
		shots: shots({
			base: { label: "cg_3d", confidence: 0.5, decided_by: "agent" },
			deterministic: { probs: { ai_video: 0.6, cg_3d: 0.3 } },
			review: { raw_probs: { cg_3d: 0.5, live_action: 0.45 } },
		}),
	});
	expect(await unsettled.propose()).toMatchObject({
		ok: true,
		unread: { cuts: 2, unreviewed: 0 },
	});
});

test("the schema offers the frames and the step words Fishcut has and takes no times", () => {
	const { tool } = analysed();
	const valid = (args: object) =>
		validateToolArguments(tool, {
			type: "toolCall",
			id: "call",
			name: tool.name,
			arguments: JSON.parse(JSON.stringify(args)),
		});
	expect(() => valid(INPUT)).not.toThrow();
	expect(() => valid({ ...INPUT, frame: "no-such-frame" })).toThrow();
	// a time is not cut down to a cut number on its way to the tool
	const cuts = [[0.5, 1.6], ...INPUT.cuts.slice(1)];
	expect(valid({ ...INPUT, cuts })).toMatchObject({ cuts });
	expect(() => valid({ ...INPUT, times: [[0, 5]] })).toThrow();
});
