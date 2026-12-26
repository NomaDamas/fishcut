// The inspector's two inputs: a number field that sends once (Enter or blur), and a slider whose press-and-drag is
// one gesture. Inspector.tsx and TextFields.tsx build their rows from them.

import {
	type ChangeEvent,
	type KeyboardEvent as FieldKeyEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { type DraftCase, dimmedProps, useDraftChecks } from "@/features/edit";
import { isWorkEscape } from "@/shared/lib";
import { ChevronDownIcon, ChevronUpIcon, rangeFill } from "@/shared/ui";

/**
 * The draft of a typed field: it is sent once, on Enter or when the field loses focus, and only when the person typed
 * it. Enter then blur must not send twice, and a blur caused by moving the playhead (the shown value changes with it)
 * must not write the old draft at the new time. Escape (and `back`, for a draft that cannot be sent) shows the value
 * again.
 */
export function useDraftField(
	value: string,
	send: (typed: string, back: () => void) => void,
) {
	const [draft, setDraft] = useState(value);
	const dirty = useRef(false);
	useEffect(() => {
		dirty.current = false;
		setDraft(value);
	}, [value]);
	const back = () => {
		dirty.current = false;
		setDraft(value);
	};
	const leave = () => {
		if (!dirty.current) return;
		dirty.current = false;
		send(draft, back);
	};
	return {
		dirty,
		field: {
			value: draft,
			onChange: (e: ChangeEvent<HTMLInputElement>) => {
				dirty.current = true;
				setDraft(e.target.value);
			},
			onBlur: leave,
			onKeyDown: (e: FieldKeyEvent<HTMLInputElement>) => {
				if (e.key === "Enter") {
					e.preventDefault();
					leave();
				} else if (e.key === "Escape") {
					e.stopPropagation();
					back();
				} else return;
				e.currentTarget.blur();
			},
		},
	};
}

/** A number input that sends once, on Enter or when it loses focus, and only when the value changed. Enter also
 *  hands the keys back to the editor (Space plays, Delete deletes the segment), as Escape does after undoing the
 *  draft. Values are in shown units. With `prefix` the axis letter stands inside the field (CapCut식 `X`, `Y`), and
 *  with `steppers` an up and a down button at its end send the value one step away, as a typed value would (one
 *  entry per press; the keyboard has the arrow keys of the field itself, so the buttons are not Tab stops). */
export function NumberInput({
	name,
	value,
	step,
	onCommit,
	label,
	asks,
	prefix,
	steppers,
}: {
	name: string;
	value: number;
	step: number;
	onCommit: (v: number) => void;
	label?: string;
	/** An axis letter inside the field, before the value. */
	prefix?: string;
	/** Up and down buttons at the end of the field. */
	steppers?: boolean;
	/**
	 * What a commit of a value sends, built by the builder `onCommit` uses: a CapCut draft project is asked about the
	 * values one step up and one step down (one of them is the same value at a bound), and the field is dimmed when
	 * either is refused (#1534). A typed value is sent; the editor holds back a batch the daemon already refused.
	 */
	asks?: (v: number) => DraftCase;
}) {
	const checks = useDraftChecks({
		up: asks ? asks(value + step) : null,
		down: asks ? asks(value - step) : null,
	});
	const refusal = checks.refusal("up") ?? checks.refusal("down");
	const { dirty, field } = useDraftField(String(value), (typed, back) => {
		const v = Number(typed);
		if (typed.trim() === "" || !Number.isFinite(v)) back();
		else if (v !== value) onCommit(v);
	});
	// a press sends the committed value one step away; what was typed and not sent is dropped
	const bump = (by: 1 | -1) => {
		dirty.current = false;
		onCommit(Number((value + by * step).toFixed(6)));
	};
	const input = (
		<input
			id={`fld-${name}`}
			type="number"
			className="insp-input mono"
			data-testid={`field-${name}`}
			aria-label={label}
			{...dimmedProps(refusal)}
			step={step}
			{...field}
		/>
	);
	if (prefix === undefined && !steppers) return input;
	const named = label ?? name;
	return (
		<span
			className={`insp-affixed${prefix ? " has-prefix" : ""}${steppers ? " has-steppers" : ""}`}
		>
			{prefix ? (
				<span className="insp-prefix" aria-hidden="true">
					{prefix}
				</span>
			) : null}
			{input}
			{steppers ? (
				<span className="insp-steppers">
					{(["up", "down"] as const).map((way) => {
						const says = `${named} ${way === "up" ? "늘리기" : "줄이기"}`;
						return (
							<button
								key={way}
								type="button"
								tabIndex={-1}
								className="insp-step"
								data-testid={`field-${name}-${way}`}
								aria-label={says}
								{...dimmedProps(checks.refusal(way), says)}
								onClick={() => bump(way === "up" ? 1 : -1)}
							>
								{way === "up" ? (
									<ChevronUpIcon size={10} />
								) : (
									<ChevronDownIcon size={10} />
								)}
							</button>
						);
					})}
				</span>
			) : null}
		</span>
	);
}

/** What a slider does with the value it is moved to (shown units). */
export interface Slide {
	/** A pointer drag opens one gesture: every move updates it, release commits it (one entry). */
	begin(): {
		update(shown: number): void;
		commit(): void;
		cancel(): void;
	};
	/** An arrow key on the slider: presses close together are one entry. */
	step(shown: number): void;
}

/** If the document has not caught up with the slider by then (a refused edit), the slider shows it again. */
const LIVE_HOLD_MS = 1500;

/**
 * A slider's span in shown units; `ticks` are marks under it (0 dB on the volume slider). With `origin` the filled part
 * of the track runs from that value to the thumb, not from the left end (CapCut식 centre-origin slider: 0 on the
 * 조정 sliders and the 회전 slider, #1747).
 */
export interface SliderSpan {
	min: number;
	max: number;
	step: number;
	ticks?: readonly number[];
	origin?: number;
}

/**
 * A range input in shown units. A press-and-drag is one gesture; Escape during it drops the gesture and the value
 * goes back. While it is moving the slider shows its own value, not the document's (which follows a moment
 * later), so the thumb does not jump back under the pointer.
 */
export function RangeInput({
	name,
	label,
	shown,
	span,
	slide,
}: {
	name: string;
	label: string;
	shown: number;
	span: SliderSpan;
	slide: Slide;
}) {
	const [live, setLive] = useState<number | null>(null);
	const drag = useRef<{
		down: boolean;
		session: ReturnType<Slide["begin"]> | undefined;
	}>({ down: false, session: undefined });
	const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => {
		if (live !== null && !drag.current.down && Math.abs(shown - live) < 1e-6)
			setLive(null);
	}, [shown, live]);
	useEffect(() => () => clearTimeout(hold.current), []);
	const settle = () => {
		clearTimeout(hold.current);
		hold.current = setTimeout(() => setLive(null), LIVE_HOLD_MS);
	};
	const onPointerDown = () => {
		const d = drag.current;
		d.down = true;
		const done = (commit: boolean) => {
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", cancel);
			window.removeEventListener("keydown", key, true);
			d.down = false;
			const session = d.session;
			d.session = undefined;
			if (!session) return;
			if (commit) {
				session.commit();
				settle();
			} else {
				session.cancel();
				setLive(null);
			}
		};
		const up = () => done(true);
		const cancel = () => done(false);
		const key = (e: KeyboardEvent) => {
			if (!isWorkEscape(e)) return;
			e.preventDefault();
			e.stopPropagation();
			done(false);
		};
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", cancel);
		window.addEventListener("keydown", key, true);
	};
	const value = Math.min(span.max, Math.max(span.min, live ?? shown));
	const input = (
		<input
			type="range"
			className="insp-range"
			style={rangeFill(value, span.min, span.max, span.origin)}
			data-testid={`slider-${name}`}
			aria-label={label}
			min={span.min}
			max={span.max}
			step={span.step}
			value={value}
			onPointerDown={onPointerDown}
			onChange={(e) => {
				const v = Number(e.target.value);
				setLive(v);
				const d = drag.current;
				if (d.down) {
					d.session ??= slide.begin();
					d.session.update(v);
				} else {
					slide.step(v);
					settle();
				}
			}}
			onBlur={() => {
				if (!drag.current.down) setLive(null);
			}}
		/>
	);
	if (!span.ticks?.length) return input;
	// marks under the track (CapCut식 0 dB): where the value is unchanged
	return (
		<span className="insp-range-wrap">
			{input}
			{span.ticks.map((t) => (
				<i
					key={t}
					className="insp-range-tick"
					data-testid={`tick-${name}-${t}`}
					style={rangeFill(t, span.min, span.max)}
				/>
			))}
		</span>
	);
}
