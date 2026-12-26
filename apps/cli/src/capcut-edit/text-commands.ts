// `capcut text add|style|font`, `capcut caption add|style`, `capcut sticker add` (goal capcut-render row 10, #1370).
// Every one is core commands through the one edit path (engine.ts `applyEdit`): a new text or sticker is
// `segment.insert` with a seeded asset (add.ts), a look is `text.set_style` with the core values of the look given in
// CapCut's units (core text-edit.ts gives the entry, text.ts `readText` its core values), a font is `text.set_style`
// with `font_file`. The codec writer writes them into CapCut's fields.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { DraftFolder } from "@fishcut/core/capcut/draft-folder";
import { readImageSize } from "@fishcut/core/capcut/image-size";
import { readText, rgbOfHex } from "@fishcut/core/capcut/text";
import {
	styledEntry,
	TextStyleError,
	type TextStyleOptions,
	textEntryOf,
} from "@fishcut/core/capcut/text-edit";
import { fontReadWith } from "@fishcut/core/capcut/text-fonts";
import type { VideoDocument } from "@fishcut/core/document";
import { defined, type Json } from "@fishcut/core/kernel";
import { capcutFailure, failure, capcutUsage as usage } from "../client.ts";
import { addCommands, seedOfNew } from "./add.ts";
import type { EditValues } from "./commands.ts";
import {
	applyEdit,
	draftIdOf,
	type EditFlags,
	type EditPlan,
	type EditResult,
	findSegment,
} from "./engine.ts";
import {
	need,
	opt,
	parseNumber,
	parseOnOff,
	parseTime,
	required,
} from "./units.ts";

export const STICKER_DIR = "Resources/fishcut-stickers";

const userPath = (p: string, cwd: string) =>
	p.startsWith("/") ? p : join(cwd, p);

function runAddText(
	name: "text add" | "caption add",
	draftInput: string,
	v: EditValues,
	flags: EditFlags,
): Promise<EditResult> {
	const cwd = flags.cwd ?? process.cwd();
	const caption = name === "caption add";
	const text = required(v.text, "--text");
	if (text.length > 10000) usage("--text is longer than 10000 characters");
	const atUs = need(v.at, "--at", parseTime);
	const durationUs = need(v.duration, "--duration", parseTime);
	if (!(durationUs >= 1)) usage("--duration must be more than 0");
	const size = opt(v.size, "--size", parseNumber);
	if (size !== undefined && !(size > 0 && size <= 200))
		usage("--size must be above 0 and at most 200");
	if (v.color !== undefined && !(rgbOfHex(v.color) && v.color.length === 7))
		usage("--color must be #RRGGBB");
	const seed = seedOfNew(
		name,
		{ kind: "text", props: { text } },
		{
			text: {
				entry: caption ? "subtitle" : "text",
				...defined({ size, color: v.color }),
				...(v.font === undefined ? {} : { font_path: userPath(v.font, cwd) }),
				group: `${text}|${atUs}|${durationUs}`,
			},
		},
	);
	const x = v.x === undefined ? 0 : parseNumber(v.x, "--x");
	const y =
		v.y === undefined ? (caption ? -0.73 : 0.5) : parseNumber(v.y, "--y");
	return applyEdit(
		draftInput,
		(doc) => {
			const add = addCommands(doc, {
				name: caption ? "caption" : "text",
				seed,
				idSeed: `${text}|${atUs}|${durationUs}`,
				atUs,
				durationUs,
				track: v.track,
				at: { x, y },
			});
			return {
				name: `capcut ${name}`,
				commands: add.commands,
				warnings: add.warnings,
			};
		},
		flags,
	);
}

function parseAlign(v: string): "left" | "center" | "right" {
	if (v === "left" || v === "center" || v === "right") return v;
	return usage(`--align is left, center or right, not "${v}"`);
}

function styleOptions(v: EditValues): TextStyleOptions {
	return defined({
		size: opt(v.size, "--size", parseNumber),
		color: v.color,
		align: opt(v.align, "--align", parseAlign),
		italic: opt(v.italic, "--italic", parseOnOff),
		underline: opt(v.underline, "--underline", parseOnOff),
		outlineColor: v["outline-color"],
		outlineWidth: opt(v["outline-width"], "--outline-width", parseNumber),
		background: v.background,
		backgroundAlpha: opt(
			v["background-opacity"],
			"--background-opacity",
			parseNumber,
		),
		shadow: v.shadow,
		letterSpacing: opt(v["letter-spacing"], "--letter-spacing", parseNumber),
		lineSpacing: opt(v["line-spacing"], "--line-spacing", parseNumber),
		textAlpha: opt(v["text-opacity"], "--text-opacity", parseNumber),
	});
}

/** The `texts` entry the 조각 shows in the draft (the draft is what the document was last written as). */
function textEntry(
	draft: DraftFolder,
	doc: VideoDocument,
	segmentId: string,
): { [k: string]: Json } {
	const id = draftIdOf(doc, segmentId, "seg");
	const m = textEntryOf(draft, id);
	if (!m)
		throw failure(
			"bad_request",
			`the 조각 ${id} has no text entry in the draft (see capcut show)`,
			{ next: ["capcut", "show"] },
		);
	return m as { [k: string]: Json };
}

/** The core props that differ between two readings of a text (null: gone). */
function propsChange(
	have: { readonly [k: string]: Json },
	want: { readonly [k: string]: Json },
): { [k: string]: Json } {
	const out: { [k: string]: Json } = {};
	for (const k of new Set([...Object.keys(have), ...Object.keys(want)])) {
		if (k === "text") continue;
		const a = have[k];
		const b = want[k];
		if (JSON.stringify(a) === JSON.stringify(b)) continue;
		out[k] = b === undefined ? null : b;
	}
	return out;
}

function runEditText(
	name: "text style" | "caption style" | "text font",
	draftInput: string,
	v: EditValues,
	flags: EditFlags,
): Promise<EditResult> {
	const cwd = flags.cwd ?? process.cwd();
	const refs = v.segment ?? [];
	if (refs.length !== 1)
		usage(`--segment <id> is required (one 조각), got ${refs.length}`);
	const options = name === "text font" ? undefined : styleOptions(v);
	const fontFile =
		name === "text font"
			? userPath(required(v.font, "--font"), cwd)
			: undefined;
	return applyEdit(
		draftInput,
		(doc, at): EditPlan => {
			const found = findSegment(doc, refs[0] as string);
			if (found.segment.kind !== "text")
				throw failure(
					"bad_request",
					`the 조각 ${found.segment.id} is a ${found.segment.kind}, not a text (capcut ${name} edits texts)`,
					{ next: ["capcut", "show"] },
				);
			let change: { [k: string]: Json };
			const warnings: string[] = [];
			if (fontFile !== undefined) change = { font_file: fontFile };
			else {
				const m = textEntry(at.draft, doc, found.segment.id);
				let styled: { [k: string]: Json };
				try {
					styled = styledEntry(m, options as TextStyleOptions);
				} catch (e) {
					if (e instanceof TextStyleError)
						throw capcutFailure("bad_request", `capcut ${name}: ${e.message}`);
					throw e;
				}
				// in the font the document's own values count: a line height is that font's plus the entry's spacing
				const canvasWidth = doc.canvas.width;
				const props = doc.assets.find(
					(a) => a.id === found.segment.asset_id,
				)?.props;
				const font =
					props && fontReadWith(m, props, canvasWidth, at.fonts)?.font;
				const ctx = { canvasWidth, font };
				const have = readText(m, ctx);
				const want = readText(styled, ctx);
				if ("refused" in have || "refused" in want)
					throw failure(
						"bad_request",
						`capcut ${name}: the text entry is not readable`,
						{ next: ["capcut", "show"] },
					);
				change = propsChange(have.props, want.props);
				if (
					options?.backgroundAlpha !== undefined &&
					options.background === undefined &&
					typeof want.props.background !== "string"
				)
					warnings.push(
						"the text has no box, so --background-opacity changes nothing; give --background #RRGGBB with it",
					);
			}
			return {
				name: `capcut ${name}`,
				warnings,
				commands:
					Object.keys(change).length === 0
						? []
						: [
								{
									type: "text.set_style",
									params: { segment_id: found.segment.id, props: change },
								},
							],
			};
		},
		flags,
	);
}

function runAddSticker(
	draftInput: string,
	v: EditValues,
	flags: EditFlags,
): Promise<EditResult> {
	const cwd = flags.cwd ?? process.cwd();
	const image = userPath(required(v.image, "--image"), cwd);
	if (!existsSync(image) || !statSync(image).isFile())
		throw capcutFailure("not_found", `--image ${image} is not a file`);
	if (
		![".png", ".webp", ".jpg", ".jpeg"].includes(extname(image).toLowerCase())
	)
		usage("--image must be a .png, .webp or .jpg file");
	const atUs = need(v.at, "--at", parseTime);
	const durationUs = need(v.duration, "--duration", parseTime);
	if (!(durationUs >= 1)) usage("--duration must be more than 0");
	const bytes = readFileSync(image);
	const size = readImageSize(bytes);
	if (!size)
		throw capcutFailure(
			"bad_request",
			`--image ${image} is not a readable PNG, JPEG or WebP picture (a sticker is drawn from its picture)`,
		);
	const sha = createHash("sha256").update(bytes).digest("hex");
	const fileName = `${basename(image, extname(image)).replace(/[^A-Za-z0-9._-]/g, "_")}-${sha.slice(0, 8)}${extname(image).toLowerCase()}`;
	const x = v.x === undefined ? 0 : parseNumber(v.x, "--x");
	const y = v.y === undefined ? 0 : parseNumber(v.y, "--y");
	return applyEdit(
		draftInput,
		(doc, at) => {
			const path = join(at.target ?? at.root, STICKER_DIR, fileName);
			const add = addCommands(doc, {
				name: "sticker",
				seed: seedOfNew(
					"sticker add",
					{
						kind: "image",
						name: basename(image, extname(image)),
						props: { width: size.width, height: size.height },
					},
					{ path, sticker: {} },
				),
				idSeed: `${path}|${atUs}|${durationUs}`,
				atUs,
				durationUs,
				track: v.track,
				at: { x, y },
				file: image,
				image: size,
			});
			return {
				name: "capcut sticker add",
				commands: add.commands,
				warnings: [
					...add.warnings,
					"a sticker entry that points at your own image is the same shape as CapCut's; whether CapCut opens it is not checked by this command",
				],
				files: [{ rel: `${STICKER_DIR}/${fileName}`, source: image }],
			};
		},
		flags,
	);
}

/** Runs one of the text commands. */
export function runTextCommand(
	name: string,
	draftInput: string,
	v: EditValues,
	flags: EditFlags,
): Promise<EditResult> {
	switch (name) {
		case "text add":
		case "caption add":
			return runAddText(name, draftInput, v, flags);
		case "text style":
		case "caption style":
		case "text font":
			return runEditText(name, draftInput, v, flags);
		case "sticker add":
			return runAddSticker(draftInput, v, flags);
		default:
			return usage(`unknown command ${name}`);
	}
}

export const TEXT_COMMAND_NAMES = [
	"text add",
	"text style",
	"text font",
	"caption add",
	"caption style",
	"sticker add",
] as const;
