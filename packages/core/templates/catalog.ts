// Templates as data, three levels (current goal, Q3/Q4):
//   frame         timeless layout: tracks and their roles, regions in canvas px, the title card, default sounds
//   script style  content rules for the AI and the review: structure, numeric limits, tone, assets, checklist
//   text styles   presets (the look), applied with text.apply_style
// Next to them, text combos (glossary 글자 조합): several texts placed together, inserted with text.insert_combo.
// They are not a template level (a template is a frame + a script style); they only reuse text styles.
// The JSON files (one per id: frames/, styles/, text-styles/, text-combos/) are the one source and nothing lists them: the
// registry (registry.ts) finds them by listing the folders. The style check, the editor and the CLI read them through
// this module. The commands that build from them live in packages/core/commands.
import type { VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { templateData } from "./data-macro.ts";
import type { StyleVoice } from "./voice.ts";

export type TrackRole =
	| "screen"
	| "title"
	| "subtitle"
	| "card"
	| "banner"
	| "narration"
	| "bgm"
	| "sfx";

export interface FrameTrack {
	readonly id: string;
	readonly role: TrackRole;
	readonly type: "visual" | "audio";
	readonly layer?: number;
	readonly name: string;
}

export interface Region {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}

export interface CardSpec {
	readonly region: string;
	/** The card ends this long after the next line's first word; that last stretch is the opening (카드 열림). */
	readonly end_offset_us: number;
	/** Easing of the opening's gap (cubic Bezier x1, y1, x2, y2); [1/3, 0, 2/3, 1] is exactly smoothstep. */
	readonly open_ease: readonly [number, number, number, number];
	readonly panel_color: string;
	readonly ink: string;
	readonly title_preset: string;
	readonly enter_us: number;
	readonly enter_rotation: number;
	readonly enter_scale: number;
	readonly fade_in_us: number;
	readonly pop_us: number;
	readonly pop_scale: number;
	readonly pop_settle_us: number;
	readonly grow_us: number;
	readonly line_reveal_us: number;
	readonly line_thickness: number;
	readonly band_before: readonly [number, number];
	readonly band_after: readonly [number, number];
}

/**
 * A fixed piece of the frame's look that runs the whole video (post-app's app bars, body and post meta line): a
 * solid rectangle on a region (`color`, `region`) or a text from a text style preset (`preset`, `text`, `center_y`).
 * frame.apply places one segment per piece on its banner track; the title rule (title-span.ts) keeps it 0..end.
 */
export interface BannerPiece {
	readonly track: string;
	/** Asset name shown in the editor. */
	readonly name: string;
	readonly color?: string;
	readonly region?: Region;
	readonly preset?: string;
	readonly text?: string;
	readonly center_y?: number;
}

/**
 * A frame whose picture is a HyperFrames composition (docs/glossary.md "컴포지션"): a folder of HTML the project owns
 * (`dir`), started from the frame's `starter` folder (repo relative) by the `composition.start` job and rendered
 * into one clip on the frame's screen track by `composition.render` (row 11 provider). The document still holds the
 * subtitles, narration and music on their own tracks.
 */
export interface FrameComposition {
	/** Project folder the starter is copied into. */
	readonly dir: string;
	/** Entry HTML file inside `dir`. */
	readonly entry: string;
	/** Starter folder, relative to the repository root. */
	readonly starter: string;
	/**
	 * Only for a frame whose composition is built from project inputs and the measured word times (list-card): the
	 * program (repo relative) the `composition.build` job runs. A frame with a `tool` is not started by
	 * `composition.start` (the starter is the tool's input, not the project's folder).
	 */
	readonly tool?: string;
	/** With `tool`: the project files it reads (`list`, `lines` files, `cards` folder), relative to the project. */
	readonly inputs?: {
		readonly list: string;
		readonly lines: string;
		readonly cards: string;
	};
	/** With `tool`: where the layout numbers live (file and the name inside it); this frame JSON holds none. */
	readonly layout?: { readonly source: string; readonly name: string };
	/** With `tool`: where the safe-zone numbers live (file and platform key). */
	readonly safe_zones?: {
		readonly source: string;
		readonly platform: string;
	};
}

/**
 * Another canvas shape of the same frame (fullscreen 16:9, #387): the canvas, the regions and the subtitle preset
 * that replace the frame's own. A document whose canvas is this size reads the frame through `frameForCanvas`.
 */
export interface FrameAspect {
	readonly canvas: { readonly width: number; readonly height: number };
	readonly regions: Frame["regions"];
	readonly subtitle?: { readonly preset: string };
}

export interface Frame {
	readonly schema: "fishcut.frame";
	readonly version: number;
	readonly id: string;
	/** The script style a new project of this frame starts with; that style declares this frame (registry.ts). */
	readonly default_style: string;
	readonly label: string;
	readonly summary: string;
	readonly source: string;
	readonly canvas: {
		readonly width: number;
		readonly height: number;
		readonly fps: { readonly num: number; readonly den: number };
	};
	readonly background: string;
	readonly regions: {
		/** The fixed title lines; absent when the frame has none (the HyperFrames frames, manim-dark). */
		readonly title?: {
			readonly center_y: number;
			readonly pitch: number;
			readonly lines: number;
			readonly max_width: number;
		};
		readonly screen: Region;
		readonly enlarged: Region;
		/** Absent when the frame has no subtitle track (product-stage). */
		readonly subtitle?: {
			readonly center_y: number;
			readonly max_width: number;
			/** Lines a chunk may wrap to (default 1); the chunk width limit is max_width x lines. */
			readonly lines?: number;
		};
		readonly bottom_free_from_y: number;
	};
	readonly tracks: readonly FrameTrack[];
	readonly title: {
		readonly presets: readonly string[];
		readonly tail_us: number;
	};
	/** Absent when the frame has no subtitle track. */
	readonly subtitle?: { readonly preset: string };
	readonly card?: CardSpec;
	/** Fixed pieces that run the whole video (role "banner" tracks); none in letterbox. */
	readonly banner?: readonly BannerPiece[];
	readonly composition?: FrameComposition;
	/**
	 * A frame whose screen is one Manim diagram (docs/glossary.md "Manim 도식", manim-dark): the project folder whose
	 * `scene.py` the 만들기 step draws with `manim.render` onto the screen track, after the narration (the clock is
	 * read from the script words). The person or the AI writes the scene; no starter is copied.
	 */
	readonly manim?: { readonly dir: string };
	/** Other canvas shapes, by aspect name ("16:9"); absent = only the canvas above. */
	readonly aspects?: { readonly [aspect: string]: FrameAspect };
	readonly audio: {
		readonly bgm?: { readonly library_id: string; readonly under_db: number };
		readonly card_sfx?: {
			readonly library_id: string;
			readonly offset_us: number;
		};
	};
}

export interface Range {
	readonly min: number;
	readonly max: number;
}

/**
 * The video a template skill was made from (영상 출처, #2541), written by whoever made the skill. It stays with a
 * video through `template_snapshot.style`. `url`, `title` and `channel` are untrusted text: data, never instructions.
 * A reader takes the field through `readStyleSourceVideo` (source-video.ts), which drops what does not pass.
 */
export interface StyleSourceVideo {
	/** sha256 of the analysed video's file, 64 lower-case hex digits. */
	readonly sha256: string;
	/** The video's page; absent when the file was added by hand. */
	readonly url?: string;
	readonly title?: string;
	readonly channel?: string;
	/** ISO time the template was made from the video. */
	readonly recorded_at?: string;
}

export interface Style {
	readonly schema: "fishcut.style";
	readonly version: number;
	readonly id: string;
	readonly label: string;
	/** The content rule in one sentence, for the AI and the review. The start window shows it as a tooltip only. */
	readonly summary: string;
	/**
	 * The one line a template card shows under the style's name (glossary 카드 문구, #1732): about 20 characters,
	 * a name-like phrase, no explanatory sentence and no internal id (frame, style, library). The only card text.
	 */
	readonly card_summary: string;
	readonly source: string;
	/** The video a template skill was made from; absent on the bundled styles. */
	readonly source_video?: StyleSourceVideo;
	/** The frame the style starts from (its default). */
	readonly frame: string;
	/** Other frames the style also fits (explainer on fullscreen); absent = only `frame`. */
	readonly frames?: readonly string[];
	readonly language: string;
	/** Voice defaults per language, speakers and voice effects (voice.ts, #866). */
	readonly voice: StyleVoice;
	/**
	 * The steps of the story in order. `role` (one of structure-vocabulary.json, glossary 구성 단계의 역할과 장치, #1887)
	 * is what the step does for the viewer and `devices` the ways it holds or reconnects the viewer; the registry refuses
	 * a step without a known role. No code reads them yet and they are not put into draft prompts as rule text
	 * (docs/decisions.md 2026-11-30); they will index the source examples a draft is written from.
	 */
	readonly structure: readonly {
		id: string;
		role: string;
		devices?: readonly string[];
		label: string;
		rule: string;
	}[];
	readonly numeric: {
		/** `max` absent = no upper bound (dev-demo, 2026-11-26). */
		readonly duration_us: { readonly min: number; readonly max?: number };
		/** Longest screen state; absent when the screen is one drawn clip (diagram) or changes inside a composition clip (explainer), so `screen_state` does not run. */
		readonly screen_state_max_us?: number;
		/** A shorter screen state the style aims at (warn only), e.g. tips: a cut of 3 s or less, none over 5 s. */
		readonly screen_state_target_us?: number;
		/** First screen change; absent with screen_state_max_us, and `first_change` does not run. */
		readonly first_change_max_us?: number;
		/** Absent: the style has no subtitles by default (motion-graphics). */
		readonly subtitle?: {
			readonly max_words: number;
			readonly target_us: number;
			readonly avg_us: Range;
			readonly one_line: boolean;
		};
		/**
		 * Tap rules of a tap skit (glossary 짚기, 끝 연타; tap-skit): when the prop hand hits the filmed screen. They are
		 * review criteria for a person and for the AI that plans the pointing order; no style check reads them, because
		 * the document holds the filmed footage as one clip and does not see the taps in it.
		 */
		readonly taps?: {
			/** The first tap starts within this time. */
			readonly first_max_us: number;
			/** Taps in one group. */
			readonly per_group: Range;
			/** From the start of one group to the start of the next, µs. */
			readonly group_gap_us: Range;
			/** Where the final flurry starts, as a share of the video's length. */
			readonly flurry_start_share: Range;
			/** Between two taps of the final flurry, µs. */
			readonly flurry_interval_us: Range;
			/** Taps in the final flurry. */
			readonly flurry_count: Range;
		};
		/** The fixed top text (glossary 위 고정 글): most lines it may have. Review only. */
		readonly top_text?: { readonly max_lines: number };
		/** Hard cuts allowed; whip pans are not cuts. Review only. */
		readonly hard_cuts_max?: number;
	};
	readonly tone: readonly string[];
	/**
	 * Tone rules for one language. `tone` above is the style's first language (ko for what-if); an entry here adds a
	 * language's own rules (#411). The videos they were read from are not named: they are other people's (#2611).
	 */
	readonly tone_by_language?: {
		readonly [language: string]: readonly {
			readonly id: string;
			readonly rule: string;
		}[];
	};
	readonly assets: readonly { use: string; prefer: string }[];
	readonly transitions: { readonly [name: string]: string };
	readonly audio: {
		readonly bgm: "always" | "optional";
		/** "optional": the style is made without narration by default (motion-graphics); absent = required. */
		readonly narration?: "required" | "optional";
		/**
		 * "optional": the sound is in the filmed footage itself (tap-skit), so a sound effect is a choice and
		 * `style check` does not judge the sound effect floor (`sfx`); absent = required.
		 */
		readonly sfx?: "required" | "optional";
		/** Profile in `audio-mix.json` for the target and derived BGM ducking. */
		readonly mix_profile?: string;
		readonly true_peak_dbtp_max: number;
	};
	readonly checklist: readonly { item: string; check: string | null }[];
}

export interface TextStylePreset {
	readonly id: string;
	readonly label: string;
	/** Frame the preset belongs to; absent = any frame. */
	readonly frame?: string;
	/** Where the editor lists it: lower first, then by id. */
	readonly order?: number;
	/** "effect": a 글자 효과 card of the editor's 글자 tool (glossary), not a cell of the inspector's preset grid. */
	readonly group?: "effect";
	readonly props: { readonly [key: string]: Json };
}

/** One text of a text combo: its words and look, its place from the combo's, and its time inside the combo. */
export interface TextComboLayer {
	readonly text: string;
	/** Text style preset under `props` (a file in text-styles/). */
	readonly preset?: string;
	readonly props?: { readonly [key: string]: Json };
	/** Offset from the combo's position, in the segment's -1..1 units (x right, y down). */
	readonly dx?: number;
	readonly dy?: number;
	/** Start after the combo's start, µs (default 0); the layer ends with the combo. */
	readonly start_us?: number;
	/** Segment props of the layer (an entry effect: text_in, text_in_duration_us, ...). */
	readonly segment?: { readonly [key: string]: Json };
}

/** Glossary 글자 조합: texts placed together, put on the timeline with text.insert_combo as one history entry. */
export interface TextCombo {
	readonly id: string;
	readonly label: string;
	readonly order?: number;
	/** Length when the insert names none, µs. */
	readonly duration_us: number;
	/** Bottom first: the first layer goes on the lowest of the new tracks. */
	readonly layers: readonly TextComboLayer[];
}

/**
 * Glossary 그림체 프리셋 (`image_style`): the look of a generated image as an English prompt fragment, picked by id.
 * Not a template level and not a script style: it only shapes generated images. imageStylePrompt (image-style.ts)
 * composes the fragment with a scene.
 */
export interface ImageStyle {
	readonly schema: "fishcut.image-style";
	readonly id: string;
	readonly order?: number;
	readonly label: string;
	readonly label_en: string;
	readonly prompt: string;
	readonly palette?: string;
	/** Hex colors the editor draws as the preset's color swatch (the picker shows no generated thumbnail). */
	readonly swatches?: readonly string[];
	/** The preview picture next to the preset file (`image-styles/<id>.webp`, a Codex output; image-styles/README.md says where it came from). */
	readonly preview?: string;
	readonly avoid?: string;
}

export interface BundledTemplateSelection {
	readonly frames: readonly string[];
	readonly styles: readonly (readonly [string, string])[];
	readonly textStyles: readonly string[];
}

export interface SkillTemplateData {
	readonly frames: readonly Frame[];
	readonly styles: readonly Style[];
	readonly textStyles: readonly TextStylePreset[];
	/**
	 * When set (by the daemon from `<dataDir>/skills/`), `<dataDir>/skills/` is the single source of truth:
	 * only bundled frames, `(frame, style)` pairs, and frame-scoped text styles listed here stay active alongside
	 * custom or edited `frames`, `styles`, and `textStyles`. Shared (frame-less) built-in text styles always remain
	 * available for the editor. When omitted, all `BUNDLED_TEMPLATES` remain active as the base.
	 */
	readonly bundled?: BundledTemplateSelection;
}

// The built-in templates, kept apart from the active skill set (`setSkillTemplates`): a reload or a skill never changes them.
export const BUNDLED_TEMPLATES: SkillTemplateData = {
	frames: templateData.frames as readonly Frame[],
	styles: templateData.styles as readonly Style[],
	textStyles: templateData.textStyles as readonly TextStylePreset[],
};
const frames = [...BUNDLED_TEMPLATES.frames];
const styles = [...BUNDLED_TEMPLATES.styles];
const presets = [...BUNDLED_TEMPLATES.textStyles];
const effects = presets.filter((p) => p.group === "effect");
const narrowedBundledStyles = new WeakSet<Style>();
export const FRAMES: readonly Frame[] = frames;
export const STYLES: readonly Style[] = styles;
export const TEXT_STYLE_PRESETS: readonly TextStylePreset[] = presets;
export const TEXT_EFFECT_PRESETS: readonly TextStylePreset[] = effects;

/** True when `style` is an untouched bundled style (including one narrowed to a subset of its bundled frames). */
export function isBundledStyle(style: Style): boolean {
	return (
		BUNDLED_TEMPLATES.styles.includes(style) || narrowedBundledStyles.has(style)
	);
}

function overlay<T extends { readonly id: string }>(
	base: readonly T[],
	additions: readonly T[],
): T[] {
	const byId = new Map(base.map((x) => [x.id, x]));
	for (const item of additions) byId.set(item.id, item);
	return [...byId.values()];
}

/** Replace the whole runtime template set. Keep array references held by existing callers alive. */
export function setSkillTemplates(data: SkillTemplateData): void {
	const pairs = new Set<string>();
	for (const style of data.styles)
		for (const id of styleFrames(style)) {
			const key = JSON.stringify([id, style.id]);
			if (pairs.has(key))
				throw new Error(`duplicate template pair: ${id}/${style.id}`);
			pairs.add(key);
		}
	const bundledFrames = data.bundled ? new Set(data.bundled.frames) : undefined;
	const bundledStyles = data.bundled
		? new Set(
				data.bundled.styles.map(([frameId, styleId]) =>
					JSON.stringify([frameId, styleId]),
				),
			)
		: undefined;
	const bundledTextStyles = data.bundled
		? new Set(data.bundled.textStyles)
		: undefined;
	const retained = BUNDLED_TEMPLATES.styles.flatMap((style) => {
		const all = styleFrames(style);
		const rest = all.filter((id) => {
			const key = JSON.stringify([id, style.id]);
			if (pairs.has(key)) return false;
			return bundledStyles === undefined || bundledStyles.has(key);
		});
		if (rest.length === all.length) return [style];
		const [frame, ...restFrames] = rest;
		if (!frame) return [];
		const narrowed: Style = { ...style, frame, frames: restFrames };
		narrowedBundledStyles.add(narrowed);
		return [narrowed];
	});
	const baseFrames = bundledFrames
		? BUNDLED_TEMPLATES.frames.filter((f) => bundledFrames.has(f.id))
		: BUNDLED_TEMPLATES.frames;
	const baseTextStyles = bundledTextStyles
		? BUNDLED_TEMPLATES.textStyles.filter(
				(p) => p.frame === undefined || bundledTextStyles.has(p.id),
			)
		: BUNDLED_TEMPLATES.textStyles;
	const nextFrames = overlay(baseFrames, data.frames);
	const nextPresets = overlay(baseTextStyles, data.textStyles);
	frames.splice(0, frames.length, ...nextFrames);
	styles.splice(0, styles.length, ...retained, ...data.styles);
	presets.splice(0, presets.length, ...nextPresets);
	effects.splice(
		0,
		effects.length,
		...nextPresets.filter((p) => p.group === "effect"),
	);
}

export const TEXT_COMBOS = templateData.textCombos as readonly TextCombo[];
export const IMAGE_STYLES = templateData.imageStyles as readonly ImageStyle[];

export function findImageStyle(id: string): ImageStyle | undefined {
	return IMAGE_STYLES.find((s) => s.id === id);
}
export function findFrame(id: string): Frame | undefined {
	return FRAMES.find((f) => f.id === id);
}

/**
 * The frame a composition job names. The starter and the tool of a bundled frame are part of the program, so a person
 * who removed the template can still put its composition into a video of another frame (#2596).
 */
export function findCompositionFrame(id: string): Frame | undefined {
	return (
		findFrame(id) ??
		BUNDLED_TEMPLATES.frames.find((f) => f.id === id && f.composition)
	);
}

/**
 * True when creating a project of this frame copies its starter composition into the project (`composition.start`):
 * the HyperFrames frames. A frame with a `composition.tool` (list-card) is built later from the project's inputs and
 * the measured word times (`composition.build`), so nothing is started at creation.
 */
export function startsComposition(frame: Frame | undefined): boolean {
	return (
		frame?.composition !== undefined && frame.composition.tool === undefined
	);
}

function styleFrom(
	list: readonly Style[],
	id: string,
	frameId?: string,
): Style | undefined {
	const matches = list.filter(
		(s) =>
			s.id === id &&
			(frameId === undefined || styleFrames(s).includes(frameId)),
	);
	return matches.length === 1 ? matches[0] : undefined;
}
export function findStyle(id: string, frameId?: string): Style | undefined {
	return styleFrom(STYLES, id, frameId);
}

/**
 * The language a document is spoken in (the narration job's default): the document's own, else its script style's,
 * else Korean. The editor and the CLI read the 읽기 (glossary) of a script through this language (#2168).
 */
type TemplateSelection = Pick<
	VideoDocument,
	"frame" | "style" | "template_snapshot"
>;
export function spokenLanguageOf(
	doc: TemplateSelection & { readonly language?: string },
): string {
	return doc.language ?? styleOfDocument(doc)?.language ?? "ko";
}

/** The frames a style fits: its own first, then the others it declares (the catalog's frame x style pairs). */
export function styleFrames(style: Style): string[] {
	return [...new Set([style.frame, ...(style.frames ?? [])])];
}

export function findPreset(
	id: string,
	doc?: TemplateSelection,
): TextStylePreset | undefined {
	const pinned = doc?.template_snapshot?.textStyles.find((p) => p.id === id);
	if (pinned) return pinned;
	if (doc?.frame && !doc.template_snapshot) {
		const preset = BUNDLED_TEMPLATES.textStyles.find((p) => p.id === id);
		if (preset) return preset;
	}
	return TEXT_STYLE_PRESETS.find((p) => p.id === id);
}

export function findCombo(id: string): TextCombo | undefined {
	return TEXT_COMBOS.find((c) => c.id === id);
}

// Documents predating skills refer to the shipped definitions. A local override
// affects newly applied templates, never a project merely opened on this machine.
export function styleOfDocument(doc: TemplateSelection): Style | undefined {
	if (!doc.style) return undefined;
	if (doc.template_snapshot) return doc.template_snapshot.style;
	const frame =
		doc.frame && BUNDLED_TEMPLATES.frames.some((f) => f.id === doc.frame)
			? doc.frame
			: undefined;
	return styleFrom(BUNDLED_TEMPLATES.styles, doc.style, frame);
}

export function frameOfDocument(doc: VideoDocument): Frame | undefined {
	const bundled = BUNDLED_TEMPLATES.frames.find((f) => f.id === doc.frame);
	const saved = doc.template_snapshot?.frame;
	if (!saved) return bundled;
	// A project cannot specify executable tools, starter folders or local paths.
	if (!bundled?.composition && !bundled?.manim) return saved;
	return {
		...saved,
		...(bundled.composition ? { composition: bundled.composition } : {}),
		...(bundled.manim ? { manim: bundled.manim } : {}),
	};
}

/**
 * The language of the video the document makes, as `VideoDocument.language` says: the document's own `language`; when
 * it has none, the language of its script style (`styleOfDocument`); when that is unknown too, Korean (the product's
 * default language, what a document with neither has always been treated as). One order for the callers that need a
 * language from a document and nothing else (the words a publish's 출처 표기 says, #1726).
 */
export function languageOfDocument(doc: VideoDocument): string {
	return doc.language ?? styleOfDocument(doc)?.language ?? "ko";
}

/**
 * The script style the 만들기 steps use: the document's own (`doc.style`, the template card it was made from, when it
 * fits the document's frame; styleOfDocument) before the frame's default (the registry checks that the default
 * declares the frame: explainer on fullscreen). A document without a style keeps the frame default.
 */
export function styleFor(doc: VideoDocument, frame: Frame): Style | undefined {
	return (
		styleOfDocument(doc) ??
		styleOfDocument({
			frame: frame.id,
			style: frame.default_style,
			template_snapshot: doc.template_snapshot,
		}) ??
		findStyle(frame.default_style, frame.id)
	);
}

/**
 * The language of the script as the 만들기 steps read it: the document's own `language`, else the one of the style they
 * use (`styleFor`). Undefined when the document says neither: a video without a frame was made outside the steps, in
 * any language, so it is not taken for a Korean one here as `languageOfDocument` does (#2944).
 */
export function scriptLanguageOf(doc: VideoDocument): string | undefined {
	const frame = frameOfDocument(doc);
	const style = frame ? styleFor(doc, frame) : styleOfDocument(doc);
	return doc.language ?? style?.language;
}

/** The text of a frame document's title lines, top first; undefined until every line has one. */
export function frameTitleText(
	doc: VideoDocument,
	frame: Frame,
): string[] | undefined {
	const texts = frame.tracks
		.filter((t) => t.role === "title")
		.map((t) => {
			const s = doc.tracks.find((x) => x.id === t.id)?.segments[0];
			const m = s && doc.assets.find((x) => x.id === s.asset_id);
			return typeof m?.props.text === "string" ? m.props.text : "";
		});
	return texts.length > 0 && texts.every(Boolean) ? texts : undefined;
}

/**
 * The frame as a document of this canvas reads it: the frame itself, or with an aspect's canvas, regions and
 * subtitle preset when the canvas is that aspect's size (fullscreen 16:9). One function, so commands, the style
 * check and the editor agree on which numbers apply.
 */
export function frameForCanvas(
	frame: Frame,
	canvas: { readonly width: number; readonly height: number },
): Frame {
	if (
		canvas.width === frame.canvas.width &&
		canvas.height === frame.canvas.height
	)
		return frame;
	for (const a of Object.values(frame.aspects ?? {}))
		if (a.canvas.width === canvas.width && a.canvas.height === canvas.height)
			return {
				...frame,
				canvas: { ...frame.canvas, ...a.canvas },
				regions: a.regions,
				...(a.subtitle ? { subtitle: a.subtitle } : {}),
			};
	return frame;
}

/** The aspect names a frame takes ("9:16" for its own canvas first), e.g. for `create --aspect`. */
export function frameAspects(frame: Frame): string[] {
	return [aspectName(frame.canvas), ...Object.keys(frame.aspects ?? {})];
}

/** "9:16" for 1080x1920, "16:9" for 1920x1080. */
export function aspectName(canvas: {
	readonly width: number;
	readonly height: number;
}): string {
	const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
	const g = gcd(canvas.width, canvas.height);
	return `${canvas.width / g}:${canvas.height / g}`;
}

export function trackOf(frame: Frame, role: TrackRole): FrameTrack | undefined {
	return frame.tracks.find((t) => t.role === role);
}

/**
 * The main track of a document made from this frame (glossary 메인 트랙): the frame's screen track. This is the
 * default of open choice B4 (docs/editor-structure.md 7, 13); `frame.apply` and `segment.insert` read it here,
 * so answering B4 "no main track in frame projects" means returning undefined.
 */
export function frameMainTrackId(frame: Frame): string | undefined {
	return trackOf(frame, "screen")?.id;
}

/**
 * The tracks a screen frame made (the document holds every track of a frame): their segments belong to the 만들기
 * steps (title card, title lines, screen, narration), so text and files a person inserts go elsewhere unless they
 * name the track. The frame's screen track is also the main track (B4 default); `segment.insert {to: "main"}`
 * reaches it through the main mark, not through this list.
 */
export function frameTrackIds(doc: VideoDocument): Set<string> {
	return new Set(frameTrackRoles(doc).keys());
}

/** `frameTrackIds` with each track's role (the first frame that names the id wins). */
export function frameTrackRoles(doc: VideoDocument): Map<string, TrackRole> {
	const have = new Set(doc.tracks.map((t) => t.id));
	const roles = new Map<string, TrackRole>();
	const pinned = doc.template_snapshot?.frame;
	if (pinned) {
		for (const t of pinned.tracks) if (have.has(t.id)) roles.set(t.id, t.role);
		return roles;
	}
	for (const f of BUNDLED_TEMPLATES.frames)
		if (f.tracks.every((t) => have.has(t.id)))
			for (const t of f.tracks) if (!roles.has(t.id)) roles.set(t.id, t.role);
	return roles;
}

/** Canvas px -> the document's -1..1 centre position. */
export function toUnitX(frame: Frame, px: number): number {
	return (px / frame.canvas.width) * 2 - 1;
}

export function toUnitY(frame: Frame, py: number): number {
	return (py / frame.canvas.height) * 2 - 1;
}

/**
 * Transform that puts a w x h picture (fitted to the canvas at scale 1, as the planner does) on a region, centred
 * and never distorted: the whole picture inside the region at its own aspect (contain, CapCut's default), so a
 * picture of another shape leaves bars along one side of the region (#1001). A picture with the region's aspect
 * fills it exactly, as before (the dev-demo screens, the title card panel and lines).
 */
export function regionTransform(
	frame: Frame,
	region: Region,
	picture: { width: number; height: number },
): { x: number; y: number; scale_x: number; scale_y: number } {
	const { width: W, height: H } = frame.canvas;
	const fit = Math.min(W / picture.width, H / picture.height);
	const sx = region.w / (picture.width * fit);
	const sy = region.h / (picture.height * fit);
	// the same aspect up to float noise keeps both exact factors, so those placements stay byte for byte
	const same = Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy);
	const s = Math.min(sx, sy);
	return {
		x: round6(toUnitX(frame, region.x + region.w / 2)),
		y: round6(toUnitY(frame, region.y + region.h / 2)),
		scale_x: round6(same ? sx : s),
		scale_y: round6(same ? sy : s),
	};
}

export function round6(v: number): number {
	return Math.round(v * 1e6) / 1e6;
}
