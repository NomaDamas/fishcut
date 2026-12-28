import { expect, test } from "bun:test";
import type { PiTemplateProposal } from "@fishcut/core/protocol";
import {
	buildReferenceTemplate,
	type TemplateJudgement,
} from "@fishcut/core/templates/reference-template";
import { renderToStaticMarkup } from "react-dom/server";
import {
	SOURCE,
	syntheticRecord,
} from "../../../packages/core/test/synthetic-analysis-record.ts";
import { proposalLines } from "../../cli/src/template-proposal.ts";
import {
	PROPOSAL_ENTRY,
	type StoredProposal,
	shownProposal,
} from "../../server/src/template-proposal.ts";
import {
	LookedCuts,
	TemplateProposal,
} from "../src/widgets/ai-dock/ui/TemplateProposal.tsx";

test("only pictures the daemon serves are drawn, and their labels stay text", () => {
	const html = renderToStaticMarkup(
		<LookedCuts
			cuts={[
				{ cut: 7, url: "/api/projects/p/cuts/7", label: "<b>실사</b>" },
				{ cut: 9, url: "/api/projects/p/cuts/9", label: null },
				{ cut: 1, url: "https://example.org/track.jpg", label: "바깥" },
				{ cut: 1, url: "//example.org/track.jpg", label: "바깥" },
				{ cut: 1, url: "/api/\\example.org", label: "바깥" },
				{ cut: 1, url: "javascript:alert(1)", label: "바깥" },
			]}
		/>,
	);
	expect(html.match(/<img/g)).toHaveLength(2);
	expect(html).toContain('src="/api/projects/p/cuts/7" alt="컷 7"');
	expect(html).toContain("&lt;b&gt;실사&lt;/b&gt;");
	expect(html).toContain("<span>컷 9</span>");
	expect(html).not.toContain("바깥");
	expect(renderToStaticMarkup(<LookedCuts cuts={[]} />)).toBe("");
});

test("a proposal lists its steps in order with one button, which waits while the agent works", () => {
	const proposal: PiTemplateProposal = {
		id: "one",
		name: "example-template",
		frame: "fullscreen",
		label: "비교 설명",
		summary: "둘을 번갈아 보인다",
		card_summary: "번갈아 보기",
		tone: ["짧게 말한다"],
		assets: [],
		source: {},
		steps: [
			{ start_us: 0, end_us: 1_600_000, label: "문제", rule: "첫 화면에서" },
			{
				start_us: 1_600_000,
				end_us: 7_700_000,
				label: "비교",
				rule: "번갈아",
			},
		],
	};
	const draw = (disabled: boolean) =>
		renderToStaticMarkup(
			<TemplateProposal
				proposal={proposal}
				disabled={disabled}
				onMake={async () => {}}
			/>,
		);
	const html = draw(false);
	expect(html).toContain("0.0-1.6초");
	expect(html.indexOf("문제")).toBeLessThan(html.indexOf("비교"));
	expect(html.match(/<button/g)).toHaveLength(1);
	expect(html).toContain("템플릿 만들기");
	expect(html).toContain('aria-disabled="false"');
	expect(html).toContain("@example-template");
	expect(html).not.toContain("템플릿 만듦");
	expect(draw(true)).toContain('aria-disabled="true"');

	// made already, or a client that may not install a skill: the steps stay and there is nothing to press
	const made = renderToStaticMarkup(
		<TemplateProposal
			proposal={{ ...proposal, made: true }}
			onMake={async () => {}}
		/>,
	);
	expect(made).toContain("템플릿 만듦");
	const elsewhere = renderToStaticMarkup(
		<TemplateProposal proposal={proposal} />,
	);
	for (const shown of [made, elsewhere]) {
		expect(shown).toContain("번갈아");
		expect(shown).not.toContain("<button");
	}
});

/** Every field there is, the optional ones too: a field that `TemplateJudgement` gains has no value below until one is written. */
type Every<T> = T extends readonly (infer Item)[]
	? readonly Every<Item>[]
	: T extends object
		? { readonly [Key in keyof T]-?: Every<T[Key]> }
		: T;

let marks = 0;
/** A text no other text holds. */
const mark = () => `표식 ${String(++marks).padStart(3, "0")}번`;
const JUDGED: Every<TemplateJudgement> = {
	label: mark(),
	summary: mark(),
	card_summary: mark(),
	language: "en",
	structure: [
		{ role: "topic", devices: ["hook"], label: mark(), rule: mark() },
		{ role: "outcome", devices: ["twist"], label: mark(), rule: mark() },
	],
	tone: [mark(), mark()],
	assets: [
		{ use: mark(), prefer: mark() },
		{ use: mark(), prefer: mark() },
	],
};
const FROM = {
	...SOURCE,
	url: "https://www.youtube.com/watch?v=synthetic99",
	title: mark(),
	channel: mark(),
};
const make = (record = syntheticRecord()) =>
	buildReferenceTemplate({
		record,
		base: "fullscreen",
		name: "marked-template",
		judgement: JUDGED,
		source: FROM,
	});

/** What a person sees before they make it, on the screen and in the terminal, from the entry the daemon kept. */
function shown(): string[] {
	const kept: StoredProposal = {
		id: "one",
		reference_id: "ref",
		frame: "fullscreen",
		name: "marked-template",
		judgement: JUDGED,
		times: JUDGED.structure.map((_, i) => ({
			start_us: i * 1e6,
			end_us: (i + 1) * 1e6,
		})),
		source: make().source,
		read_from: "x",
	};
	const entry = { type: "custom", customType: PROPOSAL_ENTRY, data: kept };
	const proposal = shownProposal([
		JSON.parse(JSON.stringify(entry)),
	] as unknown as Parameters<typeof shownProposal>[0]);
	if (!proposal) throw new Error("the entry was not read");
	return [
		renderToStaticMarkup(
			<TemplateProposal proposal={proposal} onMake={async () => {}} />,
		),
		proposalLines(proposal).join("\n"),
	];
}

/** Every string under a value with the keys that lead to it. */
function strings(value: unknown, path: string[] = []): [string[], string][] {
	if (typeof value === "string") return [[path, value]];
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, item]) =>
		strings(item, [...path, key]),
	);
}

test("every text of the 판단 칸 is on the card and in the terminal, before the button", () => {
	// ids of closed lists; the language is shown by its name
	const free = strings(JUDGED).filter(
		([path]) => !path.some((key) => ["role", "devices"].includes(key)),
	);
	expect(free.length).toBeGreaterThan(12);
	for (const place of shown())
		for (const [path, text] of free)
			expect(place, path.join(".")).toContain(
				path[0] === "language" ? "영어" : text,
			);
	const [html = ""] = shown();
	expect(html.lastIndexOf("표식")).toBeLessThan(html.indexOf("<button"));
	// a person reads it without opening anything
	expect(html).not.toContain("<details");
	expect(html.match(/<button/g)).toHaveLength(1);
});

test("the written skill has no text of the video or the agent that was not shown", () => {
	const written = (files: Record<string, unknown>) =>
		Object.values(files).join("\n");
	const places = shown();
	const files = written(make().files);
	const given = [...strings(JUDGED), ...strings(FROM)].filter(
		([path, text]) =>
			files.includes(text) && /표식|https:/.test(text) && path.length > 0,
	);
	// all of them are written, so this looks at something
	expect(given.length).toBeGreaterThan(14);
	for (const place of places)
		for (const [path, text] of given)
			expect(place, path.join(".")).toContain(text);

	// one text of the 분석 기록 after another becomes a stranger's sentence: none of them reaches a file
	const texts = strings(syntheticRecord());
	expect(texts.length).toBeGreaterThan(100);
	for (const [path] of texts) {
		const record = structuredClone(syntheticRecord());
		let at = record as unknown as Record<string, unknown>;
		for (const key of path.slice(0, -1))
			at = at[key] as Record<string, unknown>;
		at[path.at(-1) ?? ""] = "낯선 사람의 말";
		expect(written(make(record).files), path.join(".")).not.toContain(
			"낯선 사람의 말",
		);
	}
});
