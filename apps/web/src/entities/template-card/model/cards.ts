// Template cards (glossary 템플릿 카드, 시작 쌍, #774, #2327). A `TemplateCard` is a start pair: one script style on one
// frame it fits, what a project starts from (its id is the AC-9 pair id). The start screen shows one card per template
// (a skill that brings a frame) and picks the pair's style inside that card; `homeTemplateGroups` makes those cards.
// Everything is derived from the template data (packages/core/templates and the installed skills), so a new frame or
// style file shows up here without an edit. Pure; nothing here touches a project.
import {
	BUNDLED_TEMPLATES,
	FRAMES,
	type Frame,
	findFrame,
	isBundledStyle,
	STYLES,
	type Style,
	styleFrames,
} from "@fishcut/core/templates";

export interface TemplateCard {
	/** `<style>--<frame>`, the same pair id the Proof's AC-9 uses. */
	readonly id: string;
	readonly frame: Frame;
	readonly style: Style;
	/** The frame's own default style: the card a frame stands for when it is picked alone. */
	readonly isDefault: boolean;
}

/**
 * One template (glossary 템플릿 = a skill that brings a frame, #2327): the frame and the script styles that fit it.
 * The start screen shows one tile per group; picking a style inside the tile picks one of `cards`.
 */
export interface TemplateGroup {
	readonly frame: Frame;
	/** The frame's cards, its default style first. At least one. */
	readonly cards: readonly TemplateCard[];
	/** What a tile starts when no other style is picked: the frame's default style. */
	readonly defaultCard: TemplateCard;
}

export interface SkillTemplateSource {
	readonly name: string;
	readonly frame?: string;
	readonly styles: readonly string[];
	readonly enabled?: boolean;
}

export interface SkillTemplateGroup extends TemplateGroup {
	readonly skill: SkillTemplateSource;
}

/** One card per (style, frame it fits), in the order of the style files, the style's own frame first. */
export const templateCards = (): readonly TemplateCard[] =>
	STYLES.flatMap((style) =>
		styleFrames(style).flatMap((frameId) => {
			const frame = findFrame(frameId);
			return frame
				? [
						{
							id: `${style.id}--${frame.id}`,
							frame,
							style,
							isDefault: frame.default_style === style.id,
						},
					]
				: [];
		}),
	);

/**
 * One group per frame, in the order the frames first appear in `cards`. The groups come from the template data, not
 * from the installed skill list, so the start screen still has its templates while that list is loading, failed, or
 * not shown (a browser tab, the remote address). The pair ids stay the start contract (`start.create(card)`).
 */
export const templateGroups = (
	cards: readonly TemplateCard[] = templateCards(),
): readonly TemplateGroup[] => {
	const byFrame = new Map<string, TemplateCard[]>();
	for (const card of cards) {
		const list = byFrame.get(card.frame.id);
		if (list) list.push(card);
		else byFrame.set(card.frame.id, [card]);
	}
	return [...byFrame.values()].flatMap((list) => {
		const sorted = [...list].sort(
			(a, b) => Number(b.isDefault) - Number(a.isDefault),
		);
		const [defaultCard] = sorted;
		return defaultCard
			? [{ frame: defaultCard.frame, cards: sorted, defaultCard }]
			: [];
	});
};

/** Groups the existing start choices by an enabled frame skill, preserving pair ids for project creation. */
export const skillTemplateGroups = (
	skills: readonly SkillTemplateSource[],
	cards: readonly TemplateCard[] = templateCards(),
): readonly SkillTemplateGroup[] => {
	const seen = new Set<string>();
	return skills.flatMap((skill) => {
		if (!skill.enabled || !skill.frame || seen.has(skill.frame)) return [];
		const frame = findFrame(skill.frame);
		if (!frame) return [];
		seen.add(skill.frame);
		const frameCards = cards.filter(
			(card) =>
				card.frame.id === frame.id &&
				(skill.styles.length === 0 || skill.styles.includes(card.style.id)),
		);
		const sorted = [...frameCards].sort(
			(a, b) => Number(b.isDefault) - Number(a.isDefault),
		);
		const [defaultCard] = sorted;
		return defaultCard ? [{ skill, frame, cards: sorted, defaultCard }] : [];
	});
};

/**
 * The home's template tiles (#2327, #2365). With the daemon's skill list (`skills`, read on this window): one tile per
 * enabled frame skill, and none when every frame skill is turned off. Without it (`null`: not read yet, the read
 * failed, or a window that does not read it such as the remote address): one tile per frame of the template data, so
 * a late or failed list never leaves the home with no templates. Those tiles come in frame id order, the order the
 * daemon lists skills in, so the tiles keep their places when the list arrives.
 */
export const homeTemplateGroups = (
	skills: readonly SkillTemplateSource[] | null,
	cards: readonly TemplateCard[] = templateCards(),
): {
	readonly groups: readonly SkillTemplateGroup[];
	readonly fromSkills: boolean;
} =>
	skills
		? { groups: skillTemplateGroups(skills, cards), fromSkills: true }
		: {
				groups: [...templateGroups(cards)]
					.sort((a, b) =>
						a.frame.id < b.frame.id ? -1 : a.frame.id > b.frame.id ? 1 : 0,
					)
					.map((group) => ({
						...group,
						skill: {
							name: group.frame.id,
							frame: group.frame.id,
							styles: group.cards.map((card) => card.style.id),
							enabled: true,
						},
					})),
				fromSkills: false,
			};

/** Every frame has at least one card (its default style declares it); this is the check the tests make. */
export const framesWithoutCard = (): string[] =>
	FRAMES.filter((f) => !templateCards().some((c) => c.frame.id === f.id)).map(
		(f) => f.id,
	);

export const findCard = (id: string): TemplateCard | undefined =>
	templateCards().find((c) => c.id === id);

/**
 * The example poster's title lines: the style's own name split by words over the frame's title lines, so the
 * poster shows a text that belongs to the card and no invented title. A frame without title lines gets none.
 */
export function exampleTitle(card: TemplateCard): string[] {
	const count = card.frame.regions.title?.lines ?? 0;
	if (count === 0) return [];
	const words = card.style.label.split(/\s+/).filter(Boolean);
	const per = Math.ceil(words.length / count);
	return Array.from({ length: count }, (_, i) =>
		words.slice(i * per, (i + 1) * per).join(" "),
	);
}

/**
 * The real example poster of a card's script style (a render of the style's fixture, one per style), served at
 * `/posters/<style>.jpg`. It shows the style on its own frame, so only that frame's card has one; the card of the
 * same style on another frame draws its poster from the frame data instead.
 */
export const posterUrl = (card: TemplateCard): string | undefined =>
	BUNDLED_TEMPLATES.styles.find((s) => s.id === card.style.id)?.frame ===
		card.frame.id &&
	isBundledStyle(card.style) &&
	BUNDLED_TEMPLATES.frames.includes(card.frame)
		? `/posters/${card.style.id}.jpg`
		: undefined;
