import { expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDocument } from "@fishcut/core/document";
import { createDefaultKinds, TEXT_COMBO_FIELDS } from "@fishcut/core/kinds";
import { compoundDocument } from "../../../packages/core/test/fixtures/compound-document.ts";
import { Clipboard } from "../src/features/edit/model/clipboard.ts";

test("copying attributes omits content and combo identity but retains appearance", () => {
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	const result = runner.apply(createDocument({ name: "clipboard" }), {
		type: "text.insert_combo",
		params: {
			combo_id: "combo.headline",
			at_us: 0,
			segment_ids: ["first", "second"],
		},
	});
	expect(result.ok).toBe(true);
	const clipboard = new Clipboard();
	expect(clipboard.copyAttributes(result.doc, "first")).toBe(true);
	const props = clipboard.state.attributes?.asset_props;
	expect(props?.font_size).toBe(52);
	expect(props?.text).toBeUndefined();
	for (const field of TEXT_COMBO_FIELDS) expect(props?.[field]).toBeUndefined();
});

// #1368, 884d8a8c0. Attributes copy the outer transform, while a compound's native size and duration describe its own timeline.
test("copying compound attributes and pasting them preserves the target's inner timeline and media facts", () => {
	const clipboard = new Clipboard();
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	for (const opacity of [0.25, 0.5, 0.75])
		for (const width of [320, 1080]) {
			const source = compoundDocument({ props: { opacity } });
			expect(clipboard.copyAttributes(source, "outer")).toBe(true);
			const copy = clipboard.state.attributes;
			if (!copy) throw Error("missing copied attributes");
			expect(copy.props.opacity).toBe(opacity);
			expect(copy).not.toHaveProperty("asset_props");
			const base = compoundDocument();
			const doc = {
				...base,
				assets: base.assets.map((a) =>
					a.timeline
						? { ...a, props: { ...a.props, width, height: width * 2 } }
						: a,
				),
			};
			const copied = runner.apply(doc, {
				type: "segment.paste_attributes",
				params: {
					segment_id: "outer",
					props: copy.props,
					asset_props: { width: 640, height: 360, duration_us: 2000000 },
				},
			});
			expect(copied.ok).toBe(true);
			expect(copied.doc.assets).toEqual(doc.assets);
			expect(copied.doc.tracks[0]?.segments[0]?.props.opacity).toBe(opacity);
		}
});
