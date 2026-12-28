// The 9:16 pictures of a template (.mac-poster, #770): the example poster of a script style, and the poster drawn from the
// frame data. The start window's template cards, the skills in the settings and the skill picker show the same ones (#2500).
// The drawn poster uses the frame's own regions, banner and title and subtitle presets (packages/core/templates), so it
// cannot drift from what the frame makes. One with no title line to draw (the HyperFrames frames, manim-dark, #1732) shows
// the screen's slot, "화면 자료".
import { type Frame, findPreset } from "@fishcut/core/templates";
import { type CSSProperties, type ReactNode, type Ref, useState } from "react";
import { num, str } from "@/shared/lib/json-value.ts";
import { exampleTitle, type TemplateCard } from "../model/cards.ts";

const pct = (v: number, of: number) => `${(v / of) * 100}%`;

const presetProps = (id: string | undefined) =>
	id ? findPreset(id)?.props : undefined;

const presetColor = (
	id: string | undefined,
	key: "color" | "background",
	fallback: string,
) => str(presetProps(id)?.[key], fallback);

const presetSize = (id: string | undefined, fallback: number) =>
	num(presetProps(id)?.font_size, fallback);

/** Where a text preset's line sits across the canvas: centred, or against the left or right of its wrap width. */
function presetPlace(id: string | undefined, W: number): CSSProperties {
	const props = presetProps(id);
	const align = props?.align;
	const width = num(props?.max_width, 0.9);
	const edge = pct(((1 - width) / 2) * W, W);
	if (align === "left") return { left: edge, transform: "translate(0, -50%)" };
	if (align === "right")
		return { left: "auto", right: edge, transform: "translate(0, -50%)" };
	return {};
}

export function FramePoster({
	frame,
	title,
	badge,
	ref,
}: {
	frame: Frame;
	/** A project's own title lines (the start window shows placeholders). */
	title?: readonly string[] | null;
	/** A corner label: the frame's name on a template card's poster (a project's card names its frame under the poster, #2021). */
	badge?: string;
	ref?: Ref<HTMLSpanElement>;
}) {
	const { width: W, height: H } = frame.canvas;
	const r = frame.regions;
	const titleSize = presetSize(frame.title.presets[0], 112);
	const sub = frame.subtitle?.preset;
	// a frame without title lines (the HyperFrames frames, manim-dark) shows none, product-stage no subtitles
	const titleRegion = r.title;
	const lines = (title ?? ["제목 첫 줄", "제목 둘째 줄"]).slice(
		0,
		titleRegion?.lines ?? 0,
	);
	// font sizes in container height units, so the words keep the frame's proportions at any poster size
	const size = (px: number): CSSProperties => ({
		fontSize: `${(px / H) * 100}cqh`,
	});
	const box = (at: { x: number; y: number; w: number; h: number }) => ({
		left: pct(at.x, W),
		top: pct(at.y, H),
		width: pct(at.w, W),
		height: pct(at.h, H),
	});
	return (
		<span
			ref={ref}
			className="mac-poster frame-poster"
			style={{ background: frame.background }}
			aria-hidden="true"
		>
			{(frame.banner ?? []).map((b) =>
				b.preset ? (
					<span
						key={b.track}
						className="frame-poster-banner-text"
						style={{
							top: pct(b.center_y ?? 0, H),
							color: presetColor(b.preset, "color", "#fff"),
							...size(presetSize(b.preset, 32)),
							...presetPlace(b.preset, W),
						}}
					>
						{b.text}
					</span>
				) : (
					<span
						key={b.track}
						className="frame-poster-banner"
						style={{
							...box(b.region ?? { x: 0, y: 0, w: W, h: H }),
							background: b.color,
						}}
					/>
				),
			)}
			<span className="frame-poster-screen" style={box(r.screen)}>
				{lines.length > 0 ? null : "화면 자료"}
			</span>
			{badge ? <span className="poster-badge">{badge}</span> : null}
			{lines.map((text, i) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: a title line's place is its identity (line 1, line 2); two lines may share a text
					key={i}
					className="frame-poster-title"
					style={{
						top: pct(
							(titleRegion?.center_y ?? 0) +
								(i - (lines.length - 1) / 2) * (titleRegion?.pitch ?? 0),
							H,
						),
						color: presetColor(frame.title.presets[i], "color", "#fff"),
						...size(titleSize),
						...presetPlace(frame.title.presets[i], W),
					}}
				>
					{text}
				</span>
			))}
			{title || !r.subtitle ? null : (
				<span
					className="frame-poster-subtitle"
					style={{
						top: pct(r.subtitle.center_y, H),
						color: presetColor(sub, "color", "#fff"),
						background: presetColor(sub, "background", "transparent"),
						...size(presetSize(sub, 58)),
					}}
				>
					자막이 여기에 표시됩니다
				</span>
			)}
		</span>
	);
}

/**
 * A script style's picture: its example poster `src` (a small JPEG: a real render of the style's fixture,
 * scripts/proof/lib/style-posters.ts, or the file a skill brings). Without one, or when it does not load, the poster
 * drawn from the card's frame, and without a card (a disabled skill's own frame is not in the catalog) `fallback`.
 */
export function StylePoster({
	src,
	card,
	badge,
	fallback = null,
}: {
	src?: string;
	card?: TemplateCard;
	badge?: string;
	fallback?: ReactNode;
}) {
	const [failed, setFailed] = useState<string>();
	if (src && src !== failed)
		return (
			<span className="mac-poster style-poster" aria-hidden="true">
				<img src={src} alt="" decoding="async" onError={() => setFailed(src)} />
				{badge ? <span className="poster-badge">{badge}</span> : null}
			</span>
		);
	return card ? (
		<FramePoster frame={card.frame} title={exampleTitle(card)} badge={badge} />
	) : (
		fallback
	);
}
