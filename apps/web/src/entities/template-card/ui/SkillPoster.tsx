import { SkillIcon } from "@/shared/ui";
import type { SkillPicture } from "../model/skill-posters.ts";
import { StylePoster } from "./posters.tsx";
import s from "./SkillPoster.module.css";

/**
 * A skill's picture in a list (`skillThumbnail`) or of one script style (`skillPicture`), and the skill icon in its place
 * when there is none. The width is the place's: `--skill-poster`.
 */
export function SkillPoster({ picture }: { picture?: SkillPicture }) {
	return (
		<span className={s.poster} data-testid="skill-poster" aria-hidden="true">
			<StylePoster {...picture} fallback={<SkillIcon />} />
		</span>
	);
}
