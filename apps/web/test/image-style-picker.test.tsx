// The 그림체 picker (#1616): 자동 is the pick until a preset is chosen, a preset shows as a labelled preview picture (its
// color swatches when it has none), and the pick reaches generation as `image_style` in the `image.generate` params.
// The list is a test fixture here; the real list is the daemon's (apps/server/test/image-styles-route.test.ts).
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	type ImageStyleChoice,
	ImageStylePicker,
} from "../src/shared/ui/ImageStylePicker.tsx";
import {
	AGENT_IMAGES,
	agentImageScene,
	imageStyleParams,
} from "../src/widgets/generation/lib/generation.ts";

const styles: ImageStyleChoice[] = [
	{
		id: "clay",
		label: "클레이",
		label_en: "Claymation",
		palette: null,
		swatches: ["#e8a87c", "#41b3a3"],
		preview_url: "/api/image-styles/clay/preview",
	},
	{
		id: "editorial-flat",
		label: "에디토리얼 플랫",
		label_en: "Editorial flat",
		palette: "deep navy, warm orange and cream",
		swatches: ["#1b2a49"],
		preview_url: null,
	},
];

const html = (value: string | null) =>
	renderToStaticMarkup(
		<ImageStylePicker styles={styles} value={value} onChange={() => {}} />,
	);

/** The markup of one chip, from its test id to the next chip. */
const chip = (markup: string, id: string) => {
	const at = markup.indexOf(`data-testid="image-style-picker-${id}"`);
	expect(at).toBeGreaterThan(-1);
	const start = markup.lastIndexOf("<button", at);
	return markup.slice(start, markup.indexOf("</button>", at));
};

describe("ImageStylePicker", () => {
	test("자동 is picked by default and every preset is a chip with its name", () => {
		const markup = html(null);
		expect(chip(markup, "auto")).toContain('aria-checked="true"');
		expect(chip(markup, "clay")).toContain('aria-checked="false"');
		expect(chip(markup, "clay")).toContain("클레이");
		expect(chip(markup, "editorial-flat")).toContain("에디토리얼 플랫");
		expect(chip(markup, "editorial-flat")).toContain(
			"Editorial flat · deep navy, warm orange and cream",
		);
		expect(markup).toContain('aria-label="그림체"');
	});

	test("a preset with a preview shows the picture; one without shows its color swatches", () => {
		const markup = html(null);
		expect(chip(markup, "clay")).toContain(
			'src="/api/image-styles/clay/preview"',
		);
		expect(chip(markup, "clay")).not.toContain("background:#e8a87c");
		expect(chip(markup, "editorial-flat")).not.toContain("<img");
		expect(chip(markup, "editorial-flat")).toContain("background:#1b2a49");
	});

	test("a picked preset is the one checked chip", () => {
		const markup = html("clay");
		expect(chip(markup, "clay")).toContain('aria-checked="true"');
		expect(chip(markup, "auto")).toContain('aria-checked="false"');
		expect(chip(markup, "editorial-flat")).toContain('aria-checked="false"');
	});
});

describe("the pick reaches generation", () => {
	test("image.generate params: nothing for 자동, image_style for a preset", () => {
		expect(imageStyleParams(null)).toEqual({});
		expect(imageStyleParams("clay")).toEqual({ image_style: "clay" });
	});

	test("agent images: the scene is the person's words plus the canvas and background lines; the job adds the style", () => {
		expect(AGENT_IMAGES.codex.model).toBe("codex-image");
		expect(AGENT_IMAGES.codex.provider).toBe("codex");
		expect(AGENT_IMAGES.grok.model).toBe("grok-image");
		expect(AGENT_IMAGES.grok.provider).toBe("grok");
		expect(AGENT_IMAGES.grok.transparent).toBe(false);
		expect(
			agentImageScene({
				scene: "  a fish  ",
				aspect: "9:16",
				transparent: false,
			}),
		).toBe(
			"a fish\n\nCompose the image for a 9:16 canvas. Use an opaque background.",
		);
		expect(
			agentImageScene({ scene: "a fish", aspect: "1:1", transparent: true }),
		).toBe(
			"a fish\n\nCompose the image for a 1:1 canvas. Use a transparent background where it suits the subject.",
		);
	});
});
