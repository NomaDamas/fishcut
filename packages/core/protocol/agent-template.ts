// 구성 제안 (glossary, #2542): what the chat of an 분석 프로젝트 proposes to make a 레퍼런스 템플릿 from. The daemon makes
// every value: the times from the 분석 기록, the words from the 판단 칸 it checked and kept. A person approves what is
// written, so every free text of the skill is here: `proposalRows` (packages/core/templates/proposal-rows.ts) and the
// steps are what the screen and the terminal show of it.

/** One 구성 단계 of the proposal, with the part of the video it was read from. */
export interface PiTemplateStep {
	readonly start_us: number;
	readonly end_us: number;
	readonly label: string;
	readonly rule: string;
}

/** The last 구성 제안 of a conversation. A person's 「템플릿 만들기」 is what turns it into an installed skill. */
export interface PiTemplateProposal {
	/** Names this proposal: a later one replaces it, and an answer to an old one is refused. */
	readonly id: string;
	/** The skill's name: `@name` once it is installed. */
	readonly name: string;
	/** Id of the bundled 화면 틀 it is copied from. */
	readonly frame: string;
	readonly label: string;
	readonly summary: string;
	readonly card_summary: string;
	/** Absent: the language of the frame's own 대본 스타일. */
	readonly language?: string;
	readonly steps: readonly PiTemplateStep[];
	readonly tone: readonly string[];
	readonly assets: readonly { readonly use: string; readonly prefer: string }[];
	/** The video's own title, channel and link as the skill keeps them: words of whoever uploaded it. */
	readonly source: {
		readonly title?: string;
		readonly channel?: string;
		readonly url?: string;
	};
	/** The template was made from this proposal. A record: the skill may have been removed since. */
	readonly made?: true;
}

/** 살펴본 컷 (#2542): a 컷 of the reference whose pictures the agent was given in a turn. */
export interface PiLookedCut {
	/** Its number in the 분석 기록, from 1. */
	readonly cut: number;
	/** The daemon's address of its first frame; 404 when the 분석 묶음 has no such picture any more. */
	readonly url: string;
	/** 제작 방식 as the 분석 기록 has it now; null when it does not say, or somebody looked and it is not settled. */
	readonly label: string | null;
}
