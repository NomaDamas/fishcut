// Commands for a picture segment's 마스크, 크로마 키, 배경 채우기 and 모션 블러 (kinds/picture-look.ts, docs/glossary.md,
// #1169). Each sets its own group of fields in one history step; a field given as null is taken off (the look is
// off when its main field is absent). The values are checked by the kind's field declarations when the document is
// validated after the command.
import type { Segment, VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import type { FieldSchema } from "../kinds/fields.ts";
import {
	BACKDROP_FIELDS,
	CHROMA_FIELDS,
	CURVE_FIELDS,
	HSL_FIELDS,
	LUT_FIELDS,
	MASK_FIELDS,
	MOTION_BLUR_FIELDS,
	WHEEL_FIELDS,
} from "../kinds/picture-look.ts";
import { CommandHandler } from "./command.ts";
import {
	kindOf,
	locateAsset,
	locateSegment,
	markEdited,
	updateSegment,
} from "./edit.ts";
import type { Params } from "./params.ts";
import { badParam, type CommandContext } from "./types.ts";

abstract class SetPictureLookCommand extends CommandHandler {
	abstract readonly fields: readonly string[];

	/** Extra checks against the document (e.g. a referenced asset). */
	protected check(
		_doc: VideoDocument,
		_props: { readonly [k: string]: Json },
	): void {}

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const props = p.object("props") as { readonly [k: string]: Json };
		p.done();
		const kind = kindOf(ctx.kinds, loc.segment.kind, "params.segment_id");
		const keys = Object.keys(props);
		if (keys.length === 0) badParam("props", "props is empty");
		for (const key of keys) {
			if (!this.fields.includes(key))
				badParam(
					`props.${key}`,
					`${this.type} sets only ${this.fields.join(", ")}`,
				);
			if (!kind.hasField(key))
				badParam(`props.${key}`, `a ${kind.id} segment has no ${key}`);
		}
		this.check(doc, props);
		const next: { [k: string]: Json } = { ...loc.segment.props };
		for (const key of keys) {
			const value = props[key];
			if (value === null || value === undefined) delete next[key];
			else next[key] = value;
		}
		const segment: Segment = markEdited(
			{ ...loc.segment, props: next },
			ctx.actor,
			keys.map((k) => `props.${k}`),
		);
		return updateSegment(doc, loc, segment);
	}
}

/** A command class for one group of fields: what it is called, what it does, and how its help names the fields. */
const lookCommand = (
	type: string,
	fields: FieldSchema,
	description: string,
	props = `Any of ${Object.keys(fields).join(", ")}`,
) =>
	class extends SetPictureLookCommand {
		readonly type = type;
		readonly description = description;
		readonly params = { segment_id: "Video or image segment", props };
		readonly fields = Object.keys(fields);
	};

export const SetMaskCommand = lookCommand(
	"segment.set_mask",
	MASK_FIELDS,
	"Set or clear the mask of a video or image segment (shape, position, size, rotation, feather, round, invert, text); null takes a field off",
	`Any of ${Object.keys(MASK_FIELDS).join(", ")}; mask null removes the mask`,
);

export const SetLutCommand = lookCommand(
	"segment.set_lut",
	LUT_FIELDS,
	"Set or clear the colour lookup (필터, LUT) of a video or image segment: a project luts/<sha256>.cube or a path under CapCut's User Data folder and how much of it shows; null takes a field off",
	`Any of ${Object.keys(LUT_FIELDS).join(", ")}; lut null removes the lookup`,
);

export const SetHslCommand = lookCommand(
	"segment.set_hsl",
	HSL_FIELDS,
	"Set hue, saturation and lightness of one colour band (red, orange, yellow, green, cyan, blue, purple, magenta) of a video or image segment; null takes a field off",
	`Any of ${Object.keys(HSL_FIELDS).join(", ")}; the three values are -1 .. 1`,
);

export const SetCurvesCommand = lookCommand(
	"segment.set_curves",
	CURVE_FIELDS,
	"Set the colour curves (luma, red, green, blue) of a video or image segment, each a Bezier chain of x,y pairs; null takes a curve off",
);

export const SetWheelsCommand = lookCommand(
	"segment.set_wheels",
	WHEEL_FIELDS,
	"Set the colour wheels of a video or image segment: primary (lift, gamma, gain, offset) and log (shadow, midtone, highlight, offset), each slider -1 .. 1; null takes a field off",
);

export const SetChromaKeyCommand = lookCommand(
	"segment.set_chroma_key",
	CHROMA_FIELDS,
	"Set or clear the chroma key of a video or image segment (colour, strength, edge); null takes a field off",
	`Any of ${Object.keys(CHROMA_FIELDS).join(", ")}; chroma_color null removes the key`,
);

export class SetBackdropCommand extends lookCommand(
	"segment.set_backdrop",
	BACKDROP_FIELDS,
	"Set or clear what fills the canvas behind a video or image segment (color, blur or an image asset); null takes a field off",
	`Any of ${Object.keys(BACKDROP_FIELDS).join(", ")}; backdrop null removes it`,
) {
	protected override check(
		doc: VideoDocument,
		props: { readonly [k: string]: Json },
	): void {
		const id = props.backdrop_asset;
		if (typeof id !== "string") return;
		const asset = locateAsset(doc, id).asset;
		if (asset.kind !== "image")
			badParam(
				"props.backdrop_asset",
				`asset "${id}" is a ${asset.kind}, not an image`,
			);
	}
}

export const SetMotionBlurCommand = lookCommand(
	"segment.set_motion_blur",
	MOTION_BLUR_FIELDS,
	"Set the motion blur of a video or image segment, 0 .. 1 (null or 0 = none)",
	"motion_blur",
);

export const PICTURE_LOOK_COMMANDS = [
	SetMaskCommand,
	SetChromaKeyCommand,
	SetBackdropCommand,
	SetMotionBlurCommand,
] as const;
