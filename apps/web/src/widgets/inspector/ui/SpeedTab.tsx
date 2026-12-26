// The 속도 tab (CapCut식, #1160): 표준 (one speed on a log slider, 0.1x-100x, the length before and after with the new
// length typed in, 음높이 유지, 초기화), 곡선 (없음, 사용자 지정 and six preset cards, then a curve editor: drag a
// point, + or a double-click on the line adds one, a double-click on a point takes it away, 초기화 flattens it) and
// 속도 효과 (a speed ramp with a look on its fast part). 음높이 유지 is on 표준 only. Every change is a daemon command
// (a drag is one gesture, one entry); the length follows in core.

import type { Segment } from "@fishcut/core/document";
import { type ReactNode, useRef, useState } from "react";
import {
	addCurvePoint,
	CUSTOM_CURVE_START,
	curvedSpeed,
	curvePoints,
	curvePresetOf,
	type DocumentEditor,
	DraftButton,
	dimmedProps,
	dragGesture,
	keepPitchCommand,
	keepsPitch,
	SPEED_CURVE_PRESETS,
	SPEED_EFFECT_IDS,
	SPEED_EFFECT_LABELS,
	SPEED_SLIDER,
	type SpeedPoint,
	sliderToSpeed,
	speedCommand,
	speedCurveCommand,
	speedEffectCommand,
	speedEffectOf,
	speedOfSegment,
	speedToSlider,
	useDraftCheck,
	useDraftChecks,
} from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import { formatSeconds } from "@/shared/lib";
import { PlusIcon, ResetIcon, Switch, Tabs } from "@/shared/ui";
import { NumberInput, RangeInput } from "./inputs.tsx";
import { slideOf } from "./SliderRow.tsx";

/** The curve editor's speed axis: 0.1x at the bottom, 10x at the top, log scale; 1x in the middle. */
const CURVE_MIN = 0.1;
const CURVE_MAX = 10;
const W = 240;
const H = 120;
const PAD = 8;
/** The left gutter that holds the speed labels, so they never sit on the curve. */
const LEFT = 32;
const toY = (speed: number) => {
	const f =
		(Math.log10(Math.min(CURVE_MAX, Math.max(CURVE_MIN, speed))) -
			Math.log10(CURVE_MIN)) /
		(Math.log10(CURVE_MAX) - Math.log10(CURVE_MIN));
	return PAD + (1 - f) * (H - 2 * PAD);
};
const fromY = (y: number) => {
	const f = 1 - (y - PAD) / (H - 2 * PAD);
	const lo = Math.log10(CURVE_MIN);
	const v =
		10 ** (lo + Math.min(1, Math.max(0, f)) * (Math.log10(CURVE_MAX) - lo));
	return Math.round(v * 100) / 100;
};
const toX = (x: number) => LEFT + x * (W - LEFT - PAD);
const fromX = (px: number) =>
	Math.min(1, Math.max(0, (px - LEFT) / (W - LEFT - PAD)));

/** The curve editor: the points of a speed curve over the segment's length. */
function CurveEditor({
	segment,
	editor,
	playhead,
}: {
	segment: Segment;
	editor: DocumentEditor;
	/** The playhead as a share of the segment's length (0..1), or undefined outside it. */
	playhead: number | undefined;
}) {
	const svg = useRef<SVGSVGElement>(null);
	const points = curvePoints(segment);
	/** The points while a drag is on (the document follows a moment later). */
	const [live, setLive] = useState<SpeedPoint[] | null>(null);
	const shown = live ?? points;
	/** What a double-click on point `index` sends; the first and the last point stay. */
	const without = (index: number) =>
		index === 0 || index === points.length - 1
			? null
			: [
					speedCurveCommand(
						segment.id,
						points.filter((_, i) => i !== index),
					),
				];
	// every point that can be taken away is asked about (#1534); a refused one sends nothing on a double-click
	const removals = useDraftChecks(
		Object.fromEntries(points.map((_, i) => [String(i), without(i)])),
	);
	const at = (e: { clientX: number; clientY: number }) => {
		const box = svg.current?.getBoundingClientRect();
		if (!box) return { x: 0, y: 0 };
		return {
			x: ((e.clientX - box.left) / box.width) * W,
			y: ((e.clientY - box.top) / box.height) * H,
		};
	};
	const dragPoint = (e: React.PointerEvent, index: number) => {
		if (e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		const start = points;
		const pointsAt = (ev: PointerEvent): SpeedPoint[] => {
			const p = at(ev);
			return start.map((q, i) => {
				if (i !== index) return q;
				const lo = i === 0 ? 0 : (start[i - 1] as SpeedPoint).x + 0.01;
				const hi =
					i === start.length - 1 ? 1 : (start[i + 1] as SpeedPoint).x - 0.01;
				const x = i === 0 ? 0 : i === start.length - 1 ? 1 : fromX(p.x);
				return {
					x: Math.min(hi, Math.max(lo, x)),
					speed: fromY(p.y),
				};
			});
		};
		// opened on the first real move, so a click or a double-click (take the point away) is no gesture
		dragGesture(
			editor,
			e,
			"곡선 속도 바꾸기",
			(ev) => {
				const next = pointsAt(ev);
				setLive(next);
				return [speedCurveCommand(segment.id, next)];
			},
			{
				onEnd: (_, dragged) => {
					if (dragged) setTimeout(() => setLive(null), 300);
				},
			},
		);
	};
	const addPoint = (e: React.MouseEvent) => {
		const p = at(e);
		const x = fromX(p.x);
		if (x <= 0.01 || x >= 0.99) return;
		const next = [...points, { x, speed: fromY(p.y) }].sort(
			(a, b) => a.x - b.x,
		);
		void editor.apply(
			[speedCurveCommand(segment.id, next)],
			"곡선 속도 점 넣기",
		);
	};
	const removePoint = (index: number) => {
		const commands = without(index);
		if (!commands || removals.blocked(String(index))) return;
		void editor.apply(commands, "곡선 속도 점 빼기");
	};
	const line = shown.map((p) => `${toX(p.x)},${toY(p.speed)}`).join(" ");
	return (
		<div className="speed-curve" data-testid="speed-curve-editor">
			<svg
				ref={svg}
				viewBox={`0 0 ${W} ${H}`}
				className="speed-curve-svg"
				role="img"
				aria-label="곡선 속도 편집: 점을 끌고, 선을 두 번 눌러 점을 넣고, 점을 두 번 눌러 뺍니다"
				onDoubleClick={addPoint}
			>
				<line
					className="speed-curve-base"
					x1={PAD}
					x2={W - PAD}
					y1={toY(1)}
					y2={toY(1)}
				/>
				{[1, CURVE_MAX, CURVE_MIN].map((v) => (
					<text
						key={v}
						className="speed-curve-tick"
						x={LEFT - 10}
						y={toY(v) + 3}
					>
						{v}x
					</text>
				))}
				<polyline className="speed-curve-line" points={line} />
				{playhead !== undefined ? (
					<line
						className="speed-curve-playhead"
						x1={toX(playhead)}
						x2={toX(playhead)}
						y1={PAD}
						y2={H - PAD}
					/>
				) : null}
				{shown.map((p, i) => (
					// biome-ignore lint/a11y/noStaticElementInteractions: a curve point is dragged with the pointer; the presets and the 보통 field are the keyboard path
					<circle
						// biome-ignore lint/suspicious/noArrayIndexKey: a point is its place in the curve
						key={i}
						className="speed-curve-point"
						data-testid={`speed-point-${i}`}
						data-x={p.x.toFixed(4)}
						data-speed={p.speed}
						{...dimmedProps(removals.refusal(String(i)))}
						cx={toX(p.x)}
						cy={toY(p.speed)}
						r={5}
						onPointerDown={(e) => dragPoint(e, i)}
						onDoubleClick={(e) => {
							e.stopPropagation();
							removePoint(i);
						}}
					>
						<title>
							{removals.refusal(String(i))?.reason ??
								`${Math.round(p.x * 100)}% ${p.speed}x`}
						</title>
					</circle>
				))}
			</svg>
		</div>
	);
}

/** A small picture of a speed curve for a card. */
function CurveGlyph({ points }: { points: readonly SpeedPoint[] }) {
	return (
		<svg
			viewBox={`${LEFT - PAD} 0 ${W - LEFT + PAD} ${H}`}
			className="speed-preset-glyph"
			aria-hidden="true"
		>
			<polyline
				points={points.map((q) => `${toX(q.x)},${toY(q.speed)}`).join(" ")}
			/>
		</svg>
	);
}

export function SpeedTab({
	segment,
	editor,
	playheadUs,
}: {
	segment: Segment;
	editor: DocumentEditor;
	/** The playhead (timeline µs): the curve editor's line and its + button. */
	playheadUs: number;
}) {
	const curved = curvedSpeed(segment);
	const effect = speedEffectOf(segment);
	const [mode, setMode] = useState<"normal" | "curve" | "effect" | null>(null);
	const open = mode ?? (effect ? "effect" : curved ? "curve" : "normal");
	const speed = Number(speedOfSegment(segment).toFixed(2));
	const slider = speedToSlider(speed);
	const speedAt = (position: number) => [
		speedCommand(segment.id, sliderToSpeed(position)),
	];
	const curve = (points: readonly SpeedPoint[] | null) => [
		speedCurveCommand(segment.id, points),
	];
	const span = segment.source
		? segment.source.out_us - segment.source.in_us
		: segment.duration_us;
	// the speed slider and its field ask one step away and are dimmed when it is refused: a sign, not a gate.
	// A drag, an arrow key or a typed value is sent; the editor holds back only the batch the daemon refused (#1534)
	// one slider step away, down at the top of the slider
	const stepped = slider + 1 > SPEED_SLIDER ? -1 : 1;
	const speedCheck = useDraftCheck(speedAt(slider + stepped));
	const pitch = keepsPitch(segment);
	const pitchCheck = useDraftCheck([keepPitchCommand(segment.id, !pitch)]);
	const points = curvePoints(segment);
	const preset = curvePresetOf(segment);
	const local = playheadUs - segment.at_us;
	const at =
		local >= 0 && local <= segment.duration_us
			? local / segment.duration_us
			: undefined;
	/** What + sends: a point at the playhead, on a segment that has a curve. */
	const added =
		curved && at !== undefined ? curve(addCurvePoint(points, at)) : null;
	/** What a new 기간 (seconds) sends: the speed that gives it. */
	const lengthCommands = (v: number) => [
		speedCommand(segment.id, Number((span / (v * 1e6)).toFixed(4))),
	];
	/** 기간 (CapCut식): the length at 1x, then the length now. */
	const lengths = (testId: string) => (
		<div
			className="insp-readout mono"
			data-field="duration_us"
			data-testid={testId}
		>
			{`기간 ${formatSeconds(span)} -> ${formatSeconds(segment.duration_us)}`}
		</div>
	);
	const reset = (
		testId: string,
		disabled: boolean,
		commands: CommandJson[],
		label: string,
	) => (
		<DraftButton
			className="insp-section-reset"
			data-testid={testId}
			aria-label={label}
			title={label}
			disabled={disabled}
			commands={commands}
			onPress={() => void editor.apply(commands, label)}
		>
			<ResetIcon size={14} />
		</DraftButton>
	);
	/**
	 * One card of a grid; a press sends `commands`, and null is nothing to send. A lit card is not asked about (#1534).
	 */
	const card = (
		testId: string,
		on: boolean,
		commands: CommandJson[] | null,
		entry: string,
		glyph: ReactNode,
		label: string,
	) => (
		<DraftButton
			key={testId}
			className={`speed-preset${on ? " is-on" : ""}`}
			aria-pressed={on}
			data-testid={testId}
			commands={on ? null : commands}
			onPress={() => commands && void editor.apply(commands, entry)}
		>
			{glyph}
			<span>{label}</span>
		</DraftButton>
	);
	const none = <span className="speed-preset-none" aria-hidden="true" />;
	return (
		<div className="insp-speed" data-testid="inspector-speed">
			<Tabs<"normal" | "curve" | "effect">
				look="segmented"
				ariaLabel="속도 종류"
				value={open}
				onValueChange={setMode}
				items={(
					[
						["normal", "표준"],
						["curve", "곡선"],
						["effect", "속도 효과"],
					] as const
				).map(([id, label]) => ({
					id,
					label,
					testId: `speed-mode-${id}`,
				}))}
			/>
			<div className="insp-group insp-speed-body">
				{open === "normal" ? (
					<dl className="insp-group insp-wide">
						<div className="insp-row insp-speed-head">
							<dt>속도</dt>
							<dd>
								{reset(
									"speed-reset",
									speed === 1 && !curved,
									[speedCommand(segment.id, 1)],
									"속도 초기화",
								)}
							</dd>
						</div>
						<div
							className="insp-row insp-slider-row"
							data-field="speed"
							data-value={String(speed)}
							{...speedCheck.dimmed}
						>
							<dd className="insp-slider-cell">
								<RangeInput
									name="speed"
									label="속도"
									shown={slider}
									span={{
										min: 0,
										max: SPEED_SLIDER,
										step: 1,
										ticks: [speedToSlider(1)],
									}}
									slide={slideOf(
										editor,
										`speed:${segment.id}`,
										"속도 바꾸기",
										speedAt,
									)}
								/>
								<span className="insp-number">
									<NumberInput
										name="speed"
										label="속도"
										value={speed}
										step={0.1}
										onCommit={(v) =>
											void editor.apply(
												[speedCommand(segment.id, v)],
												"속도 바꾸기",
											)
										}
										asks={(v) => [speedCommand(segment.id, v)]}
									/>
									<span className="insp-unit">x</span>
								</span>
							</dd>
						</div>
						<div className="insp-row insp-length-row" data-field="duration_us">
							<dt>기간</dt>
							<dd className="insp-length-cell">
								<span className="mono dim" data-testid="speed-length">
									{formatSeconds(span)}
								</span>
								<span className="mono dim">-&gt;</span>
								<span className="insp-number">
									<NumberInput
										name="speed-duration"
										label="새 기간"
										value={Number((segment.duration_us / 1e6).toFixed(2))}
										step={0.1}
										onCommit={(v) =>
											v > 0 &&
											void editor.apply(lengthCommands(v), "속도 바꾸기")
										}
										asks={(v) => (v > 0 ? lengthCommands(v) : null)}
									/>
									<span className="insp-unit">s</span>
								</span>
							</dd>
						</div>
						<div className="insp-row insp-switch-row">
							<dt>음높이 유지</dt>
							<dd>
								<Switch
									checked={pitch}
									{...pitchCheck.dimmed}
									onCheckedChange={(on) => {
										if (!pitchCheck.blocked())
											void editor.apply(
												[keepPitchCommand(segment.id, on)],
												on ? "음높이 유지 켜기" : "음높이 유지 끄기",
											);
									}}
									data-testid="keep-pitch"
									aria-label="음높이 유지"
								/>
							</dd>
						</div>
					</dl>
				) : open === "curve" ? (
					<>
						<fieldset className="speed-presets" aria-label="곡선 속도">
							{card(
								"speed-curve-preset-none",
								!curved,
								curved ? curve(null) : null,
								"곡선 속도 없애기",
								none,
								"없음",
							)}
							{card(
								"speed-curve-preset-custom",
								curved && !preset,
								curved ? null : curve(CUSTOM_CURVE_START),
								"곡선 속도: 사용자 지정",
								<CurveGlyph points={CUSTOM_CURVE_START} />,
								"사용자 지정",
							)}
							{SPEED_CURVE_PRESETS.map((p) =>
								card(
									`speed-curve-preset-${p.id}`,
									preset === p.id,
									curve(p.points),
									`곡선 속도: ${p.label}`,
									<CurveGlyph points={p.points} />,
									p.label,
								),
							)}
						</fieldset>
						{curved ? (
							<>
								<dl className="insp-group insp-wide">
									<div className="insp-row insp-speed-head">
										<dt>{lengths("speed-curve-length")}</dt>
										<dd>
											<DraftButton
												className="insp-section-reset"
												data-testid="speed-curve-add"
												aria-label="재생 헤드에 점 넣기"
												title="재생 헤드에 점 넣기"
												disabled={added === null}
												commands={added}
												onPress={() =>
													added && void editor.apply(added, "곡선 속도 점 넣기")
												}
											>
												<PlusIcon size={14} />
											</DraftButton>
											{reset(
												"speed-curve-reset",
												false,
												curve(points.map((p) => ({ x: p.x, speed: 1 }))),
												"곡선 속도 초기화",
											)}
										</dd>
									</div>
								</dl>
								<CurveEditor segment={segment} editor={editor} playhead={at} />
							</>
						) : null}
					</>
				) : (
					<>
						<dl className="insp-group insp-wide">
							<div className="insp-row insp-speed-head">
								<dt>속도 효과</dt>
								<dd>
									{reset(
										"speed-effect-reset",
										!effect,
										[speedEffectCommand(segment.id, null)],
										"속도 효과 없애기",
									)}
								</dd>
							</div>
						</dl>
						<fieldset className="speed-presets" aria-label="속도 효과">
							{card(
								"speed-effect-none",
								!effect,
								effect ? [speedEffectCommand(segment.id, null)] : null,
								"속도 효과 없애기",
								none,
								"없음",
							)}
							{SPEED_EFFECT_IDS.map((id) =>
								card(
									`speed-effect-${id}`,
									effect === id,
									[speedEffectCommand(segment.id, id)],
									`속도 효과: ${SPEED_EFFECT_LABELS[id]}`,
									<span
										className={`speed-effect-glyph is-${id}`}
										aria-hidden="true"
									/>,
									SPEED_EFFECT_LABELS[id],
								),
							)}
						</fieldset>
						{effect ? lengths("speed-effect-length") : null}
					</>
				)}
			</div>
		</div>
	);
}
