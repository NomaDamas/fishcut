// Which picture stands for a skill (#2500): the skill's own poster, the app's example poster, the drawn frame, or none.
import { describe, expect, test } from "bun:test";
import { BUNDLED_TEMPLATES, setSkillTemplates } from "@fishcut/core/templates";
import {
	cardPosterUrl,
	findCard,
	skillPicture,
	skillThumbnail,
} from "../src/entities/template-card/index.ts";
import { skillDescription, skillLabel } from "../src/shared/api/skills.ts";

describe("skill posters", () => {
	const letterbox = {
		frame: "letterbox",
		styles: ["fact-narration", "dev-demo"],
		bundled: true,
	};

	test("a default skill shows the app's example poster of its frame's default style", () => {
		expect(skillThumbnail(letterbox)?.src).toBe("/posters/dev-demo.jpg");
		expect(skillPicture(letterbox, "fact-narration")?.src).toBe(
			"/posters/fact-narration.jpg",
		);
	});

	test("a style on another frame than its own is drawn, and the list prefers a style with a real poster", () => {
		const fullscreen = {
			frame: "fullscreen",
			styles: ["explainer", "hey-claude", "what-if"],
			bundled: true,
		};
		const drawn = skillPicture(fullscreen, "explainer");
		expect(drawn?.src).toBeUndefined();
		expect(drawn?.card?.frame.id).toBe("fullscreen");
		expect(skillThumbnail(fullscreen)?.src).toBe("/posters/hey-claude.jpg");
		expect(
			skillThumbnail({ ...fullscreen, styles: ["explainer"] })?.card?.frame.id,
		).toBe("fullscreen");
	});

	test("the skill's own poster wins, and stands alone when the template is not in the catalog", () => {
		const posters = { "dev-demo": "/api/skills/poster?mine" };
		expect(skillThumbnail({ ...letterbox, posters })?.src).toBe(
			posters["dev-demo"],
		);
		const card = findCard("dev-demo--letterbox");
		if (!card) throw new Error("missing built-in card");
		expect(cardPosterUrl(card, { posters })).toBe(posters["dev-demo"]);
		expect(cardPosterUrl(card)).toBe("/posters/dev-demo.jpg");

		const off = {
			frame: "my-frame",
			styles: ["mine", "other"],
			bundled: false,
		};
		expect(
			skillThumbnail({ ...off, posters: { other: "/api/skills/poster?x" } }),
		).toEqual({ src: "/api/skills/poster?x", card: undefined });
		expect(skillThumbnail(off)).toBeUndefined();
	});

	test("a default skill that is turned off keeps its name, summary and pictures (#2491)", () => {
		const empty = { frames: [], styles: [], textStyles: [] };
		const row = {
			...letterbox,
			name: "letterbox",
			description: `Use the Fishcut letterbox template. ${BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox")?.summary}`,
			enabled: false,
		};
		try {
			setSkillTemplates({ ...empty, bundled: empty });
			expect(findCard("dev-demo--letterbox")).toBeUndefined();
			expect(skillLabel(row)).toBe("레터박스");
			expect(skillDescription(row)).not.toContain("Use the Fishcut");
			expect(skillThumbnail(row)?.src).toBe("/posters/dev-demo.jpg");
			expect(skillPicture(row, "fact-narration")?.card?.style.label).toBe(
				"자료 화면 지식 나레이션",
			);
			// explainer's poster is of canvas, turned off or not
			const fullscreen = {
				frame: "fullscreen",
				styles: ["explainer"],
				bundled: true,
			};
			expect(skillPicture(fullscreen, "explainer")?.src).toBeUndefined();
			// a person's own skill with the same frame id is not described by the app's copy
			expect(skillThumbnail({ ...row, bundled: false })).toBeUndefined();
		} finally {
			setSkillTemplates(empty);
		}
	});

	test("a skill of instructions only has no picture", () => {
		expect(skillThumbnail({ styles: [], bundled: false })).toBeUndefined();
	});
});
