// The start screen's template cards are derived from the template data: start pairs (one per script style on each frame
// it fits), grouped into one card per template.
import { describe, expect, test } from "bun:test";
import {
	STYLES,
	setSkillTemplates,
	styleFrames,
} from "@fishcut/core/templates";
import {
	exampleTitle,
	findCard,
	framesWithoutCard,
	homeTemplateGroups,
	posterUrl,
	skillTemplateGroups,
	templateCards,
} from "../src/entities/template-card/index.ts";

describe("template cards", () => {
	test("reload scopes a style override to one frame and removes it cleanly", () => {
		const prior = findCard("explainer--canvas");
		if (!prior) throw new Error("missing built-in card");
		const empty = { frames: [], styles: [], textStyles: [] };
		try {
			setSkillTemplates({
				...empty,
				styles: [{ ...prior.style, frames: [], label: "Local" }],
			});
			const local = findCard("explainer--canvas");
			if (!local) throw new Error("missing skill card");
			expect(local.style.label).toBe("Local");
			expect(posterUrl(local)).toBeUndefined();
			expect(findCard("explainer--fullscreen")?.style.label).toBe(
				prior.style.label,
			);
			const ids = templateCards().map((c) => c.id);
			expect(new Set(ids).size).toBe(ids.length);
		} finally {
			setSkillTemplates(empty);
		}
		expect(findCard("explainer--canvas")).toEqual(prior);
		expect(posterUrl(prior)).toBe("/posters/explainer.jpg");
	});
	test("one card per style and frame it fits, ids are <style>--<frame>", () => {
		const pairs = STYLES.flatMap((s) =>
			styleFrames(s).map((f) => `${s.id}--${f}`),
		);
		expect(templateCards().map((c) => c.id)).toEqual(pairs);
		expect(new Set(pairs).size).toBe(pairs.length);
	});

	test("every frame has a card, the HyperFrames and Manim frames too, and a default card exists", () => {
		expect(framesWithoutCard()).toEqual([]);
		expect(findCard("top-list--list-card")?.frame.id).toBe("list-card");
		expect(findCard("diagram--manim-dark")?.frame.id).toBe("manim-dark");
		expect(templateCards().some((c) => c.isDefault)).toBe(true);
		for (const c of templateCards())
			expect(c.isDefault).toBe(c.frame.default_style === c.style.id);
	});

	test("the example poster title is the style's name over the frame's title lines", () => {
		const card = findCard("dev-demo--letterbox");
		if (!card) throw new Error("no dev-demo card");
		const lines = exampleTitle(card);
		expect(lines).toHaveLength(card.frame.regions.title?.lines ?? 0);
		expect(lines.join(" ")).toBe(card.style.label);
		const noTitle = templateCards().find((c) => !c.frame.regions.title);
		if (noTitle) expect(exampleTitle(noTitle)).toEqual([]);
	});

	test("groups enabled frame skills while leaving instruction-only skills out", () => {
		const groups = skillTemplateGroups([
			{
				name: "letterbox",
				frame: "letterbox",
				styles: ["dev-demo"],
				enabled: true,
			},
			{ name: "short-plan", styles: [], enabled: true },
			{
				name: "canvas",
				frame: "canvas",
				styles: ["explainer"],
				enabled: false,
			},
		]);
		expect(groups.map((group) => group.skill.name)).toEqual(["letterbox"]);
		expect(groups[0]?.cards.map((card) => card.style.id)).toEqual(["dev-demo"]);
		expect(groups[0]?.defaultCard.frame.id).toBe("letterbox");
	});

	test("the home falls back to the template data until the skill list is read (#2365)", () => {
		const fallback = homeTemplateGroups(null);
		expect(fallback.fromSkills).toBe(false);
		// one tile per frame, in the daemon's skill order (frame ids sorted), each starting its frame's default style
		const frames = [...new Set(templateCards().map((c) => c.frame.id))].sort();
		expect(frames.length).toBeGreaterThan(0);
		expect(fallback.groups.map((g) => g.frame.id)).toEqual(frames);
		for (const g of fallback.groups) {
			expect(g.defaultCard.isDefault).toBe(true);
			expect(g.cards.every((c) => c.frame.id === g.frame.id)).toBe(true);
		}
		expect(fallback.groups.flatMap((g) => g.cards)).toHaveLength(
			templateCards().length,
		);
	});

	test("a read skill list decides, also when it turns every frame skill off (#2365)", () => {
		const none = homeTemplateGroups([]);
		expect(none).toEqual({ groups: [], fromSkills: true });
		const off = homeTemplateGroups([
			{ name: "letterbox", frame: "letterbox", styles: [], enabled: false },
		]);
		expect(off.groups).toEqual([]);
		const read = homeTemplateGroups([
			{ name: "letterbox", frame: "letterbox", styles: [], enabled: true },
		]);
		expect(read.fromSkills).toBe(true);
		expect(read.groups.map((g) => g.skill.name)).toEqual(["letterbox"]);
		expect(read.groups[0]?.cards.map((c) => c.id)).toEqual(
			homeTemplateGroups(null)
				.groups.find((g) => g.frame.id === "letterbox")
				?.cards.map((c) => c.id),
		);
	});

	test("0-template daemon catalog and narrowed shared styles preserve empty state and posters (#2491)", () => {
		const empty = { frames: [], styles: [], textStyles: [] };
		try {
			// Daemon returned 0 active template skills
			setSkillTemplates({
				...empty,
				bundled: { frames: [], styles: [], textStyles: [] },
			});
			expect(templateCards()).toEqual([]);
			expect(homeTemplateGroups([], templateCards())).toEqual({
				groups: [],
				fromSkills: true,
			});
			expect(homeTemplateGroups(null, templateCards())).toEqual({
				groups: [],
				fromSkills: false,
			});

			// Only canvas active: explainer--canvas keeps its bundled poster
			setSkillTemplates({
				...empty,
				bundled: {
					frames: ["canvas"],
					styles: [["canvas", "explainer"]],
					textStyles: ["canvas.subtitle"],
				},
			});
			const onCanvas = findCard("explainer--canvas");
			expect(onCanvas).toBeDefined();
			expect(onCanvas ? posterUrl(onCanvas) : undefined).toBe(
				"/posters/explainer.jpg",
			);

			// Only fullscreen active: explainer--fullscreen does not reuse canvas's poster
			setSkillTemplates({
				...empty,
				bundled: {
					frames: ["fullscreen"],
					styles: [["fullscreen", "explainer"]],
					textStyles: ["fullscreen.subtitle", "fullscreen.subtitle.wide"],
				},
			});
			const onFullscreen = findCard("explainer--fullscreen");
			expect(onFullscreen).toBeDefined();
			expect(onFullscreen ? posterUrl(onFullscreen) : "unexpected").toBe(
				undefined,
			);
		} finally {
			setSkillTemplates(empty);
		}
	});
});
