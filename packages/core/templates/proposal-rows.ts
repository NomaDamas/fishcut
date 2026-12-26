// What a person reads of a 구성 제안 (glossary, #2542) besides its steps: every other text the skill will hold. The
// screen and the terminal both show these rows, so neither can leave one out. A free text the skill gains has to come
// here too: apps/web/test/template-proposal.test.tsx compares the written files with what is shown.
import type { PiTemplateProposal } from "../protocol/agent-template.ts";
import { TRANSLATION_LANGUAGES } from "./captions.ts";
import { BUNDLED_TEMPLATES } from "./catalog.ts";

export interface ProposalRow {
	readonly name: string;
	readonly texts: readonly string[];
}

const languageName = (tag: string) =>
	TRANSLATION_LANGUAGES.find((l) => l.tag === tag)?.label ?? tag;

/** The rows in the order they are shown; a row without a text is left out. */
export function proposalRows(proposal: PiTemplateProposal): ProposalRow[] {
	const { label, summary, card_summary, tone, assets, source } = proposal;
	const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === proposal.frame);
	const language =
		proposal.language ??
		BUNDLED_TEMPLATES.styles.find((s) => s.id === frame?.default_style)
			?.language;
	return [
		{ name: "이름", texts: [label] },
		{ name: "소개", texts: [summary, card_summary] },
		{ name: "말투", texts: tone },
		{ name: "자료", texts: assets.map((a) => `${a.use}: ${a.prefer}`) },
		{
			name: "화면 틀",
			texts: [
				[
					frame?.label ?? proposal.frame,
					...(language ? [languageName(language)] : []),
				].join(", "),
			],
		},
		{
			name: "출처",
			texts: [source.title, source.channel, source.url].filter(
				(text) => text !== undefined,
			),
		},
	].filter(({ texts }) => texts.length > 0);
}
