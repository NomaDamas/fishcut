// Which picture stands for a skill's script style (#2500). One rule for the settings, the skill picker and the start
// window's cards: the poster in the skill's own folder, else the app's example poster of that start pair
// (`posterUrl`), else the poster drawn from the frame. Pure.
import { BUNDLED_TEMPLATES, styleFrames } from "@fishcut/core/templates";
import { type SkillSummary, skillFrame } from "@/shared/api/skills.ts";
import { findCard, posterUrl, type TemplateCard } from "./cards.ts";

export interface SkillPicture {
	readonly src?: string;
	readonly card?: TemplateCard;
}

type Skill = Pick<SkillSummary, "frame" | "styles" | "posters" | "bundled">;

/** The example poster of a card, given the skill that brings its frame (when this window knows it). */
export const cardPosterUrl = (
	card: TemplateCard,
	skill?: Pick<SkillSummary, "posters">,
): string | undefined => skill?.posters?.[card.style.id] ?? posterUrl(card);

/** The start pair of a skill's style. A default skill that is turned off has its pair in the app's own copy only. */
function skillCard(skill: Skill, styleId: string): TemplateCard | undefined {
	const frame = skillFrame(skill);
	if (!frame) return undefined;
	const id = `${styleId}--${frame.id}`;
	const card = findCard(id);
	if (card || !skill.bundled) return card;
	const style = BUNDLED_TEMPLATES.styles.find(
		(s) => s.id === styleId && styleFrames(s).includes(frame.id),
	);
	return (
		style && { id, frame, style, isDefault: frame.default_style === styleId }
	);
}

/** Undefined for a style with nothing to show: a person's own skill, turned off, that brings no poster for it. */
export function skillPicture(
	skill: Skill,
	style: string,
): SkillPicture | undefined {
	const card = skillCard(skill, style);
	const src = card ? cardPosterUrl(card, skill) : skill.posters?.[style];
	return src || card ? { src, card } : undefined;
}

/**
 * The one picture of a skill in a list: its frame's default style when that has an example poster, else the first
 * style that has one (전체 화면's default style is drawn as an empty slot), else the drawn poster. Undefined for a skill
 * of instructions only.
 */
export function skillThumbnail(skill: Skill): SkillPicture | undefined {
	const main = skillFrame(skill)?.default_style;
	const pictures = [...skill.styles]
		.sort((a, b) => Number(b === main) - Number(a === main))
		.flatMap((style) => skillPicture(skill, style) ?? []);
	return pictures.find((picture) => picture.src) ?? pictures[0];
}
