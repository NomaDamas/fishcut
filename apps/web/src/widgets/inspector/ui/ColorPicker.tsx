// The colour field of the 글자 section (CapCut식 색 고르기, #1143): a swatch with the hex value opens a panel with a
// saturation/brightness square, a hue strip, a Hex field, the eyedropper (where the browser has one), 내 색상 (the
// colours this person picked last, kept on this device) and a row of swatches. Picking sends one value: a swatch,
// a recent colour, the eyedropper and Enter in the Hex field at once; a drag on the square or the strip when the
// pointer is released. The document only ever gets #RRGGBB.
import {
	type PointerEvent as ReactPointerEvent,
	useRef,
	useState,
} from "react";
import { type DraftCase, dimmedProps, useDraftChecks } from "@/features/edit";
import { PipetteIcon, Popover } from "@/shared/ui";

export interface ColorPickerProps {
	name: string;
	label: string;
	value: string;
	onPick(hex: string): void;
	/**
	 * What picking a colour sends, built by the builder `onPick` uses: a CapCut draft project is asked about another
	 * colour (white, or black when it is white); a refused field is dimmed and still opens (#1534).
	 */
	asks?: (hex: string) => DraftCase;
}

/** Swatches under the picker (CapCut식 견본 row; Fishcut's own colours). */
export const SWATCHES = [
	"#FFFFFF",
	"#D9D9D9",
	"#8C8C8C",
	"#000000",
	"#FF3B30",
	"#FF9500",
	"#FFD60A",
	"#34C759",
	"#00C7BE",
	"#0A84FF",
	"#5E5CE6",
	"#FF2D92",
] as const;

const RECENT_KEY = "fishcut.recent-colors";
const RECENT_MAX = 8;

function readRecent(): string[] {
	try {
		const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
		return Array.isArray(v)
			? v.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX)
			: [];
	} catch {
		return [];
	}
}

function remember(hex: string): string[] {
	const next = [hex, ...readRecent().filter((c) => c !== hex)].slice(
		0,
		RECENT_MAX,
	);
	try {
		localStorage.setItem(RECENT_KEY, JSON.stringify(next));
	} catch {
		// a private window: the list just is not kept
	}
	return next;
}

const HEX = /^#?([0-9a-f]{6})$/i;

/** `#RRGGBB` (upper case) from what was typed, or undefined. */
export function normalHex(v: string): string | undefined {
	const m = HEX.exec(v.trim());
	return m ? `#${(m[1] as string).toUpperCase()}` : undefined;
}

interface Hsv {
	h: number;
	s: number;
	v: number;
}

export function hexToHsv(hex: string): Hsv {
	const n = Number.parseInt(hex.slice(1, 7), 16);
	const r = ((n >> 16) & 255) / 255;
	const g = ((n >> 8) & 255) / 255;
	const b = (n & 255) / 255;
	const max = Math.max(r, g, b);
	const d = max - Math.min(r, g, b);
	let h = 0;
	if (d > 0)
		h =
			max === r
				? ((g - b) / d + 6) % 6
				: max === g
					? (b - r) / d + 2
					: (r - g) / d + 4;
	return { h: h * 60, s: max === 0 ? 0 : d / max, v: max };
}

export function hsvToHex({ h, s, v }: Hsv): string {
	const f = (k: number) => {
		const x = (k + h / 60) % 6;
		return v - v * s * Math.max(0, Math.min(x, 4 - x, 1));
	};
	const to = (c: number) =>
		Math.round(c * 255)
			.toString(16)
			.padStart(2, "0");
	return `#${to(f(5))}${to(f(3))}${to(f(1))}`.toUpperCase();
}

function Panel({
	name,
	value,
	onPick,
	close,
}: {
	name: string;
	value: string;
	onPick(hex: string): void;
	close(): void;
}) {
	const current = value.slice(0, 7).toUpperCase();
	const [hsv, setHsv] = useState(() => hexToHsv(value));
	const [draft, setDraft] = useState(current);
	const [recent, setRecent] = useState(readRecent);
	const square = useRef<HTMLDivElement>(null);
	const live = hsvToHex(hsv);
	/** Shows a colour while it is chosen; nothing is sent yet. */
	const show = (next: Hsv) => {
		setHsv(next);
		setDraft(hsvToHex(next));
	};
	const pick = (hex: string) => {
		setRecent(remember(hex));
		setHsv(hexToHsv(hex));
		setDraft(hex);
		if (hex !== current) onPick(hex);
	};
	/** A colour to press; a 견본 (with its test id) shows when it is the field's colour. */
	const swatch = (c: string, testId?: string) => (
		<button
			key={c}
			type="button"
			className={`color-swatch${testId && c === current ? " is-on" : ""}`}
			data-testid={testId}
			style={{ backgroundColor: c }}
			title={c}
			aria-label={c}
			onClick={() => pick(c)}
		/>
	);
	const dragSquare = (e: ReactPointerEvent<HTMLDivElement>) => {
		const el = square.current;
		if (!el) return;
		el.setPointerCapture(e.pointerId);
		let last = hsv;
		const at = (x: number, y: number) => {
			const r = el.getBoundingClientRect();
			last = {
				h: hsv.h,
				s: Math.min(1, Math.max(0, (x - r.left) / r.width)),
				v: 1 - Math.min(1, Math.max(0, (y - r.top) / r.height)),
			};
			show(last);
		};
		at(e.clientX, e.clientY);
		const move = (ev: PointerEvent) => at(ev.clientX, ev.clientY);
		const up = () => {
			el.removeEventListener("pointermove", move);
			el.removeEventListener("pointerup", up);
			el.removeEventListener("pointercancel", up);
			pick(hsvToHex(last));
		};
		el.addEventListener("pointermove", move);
		el.addEventListener("pointerup", up);
		el.addEventListener("pointercancel", up);
	};
	const dropper = (
		globalThis as {
			EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> };
		}
	).EyeDropper;
	return (
		<div className="color-picker" data-testid={`color-panel-${name}`}>
			<div
				ref={square}
				className="color-square"
				data-testid={`color-square-${name}`}
				style={{ backgroundColor: hsvToHex({ h: hsv.h, s: 1, v: 1 }) }}
				onPointerDown={dragSquare}
			>
				<span
					className="color-square-knob"
					style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
				/>
			</div>
			<div className="color-row">
				<input
					type="range"
					className="color-hue"
					data-testid={`color-hue-${name}`}
					aria-label="색상"
					min={0}
					max={359}
					value={Math.round(hsv.h)}
					onChange={(e) => show({ ...hsv, h: Number(e.currentTarget.value) })}
					onPointerUp={() => pick(live)}
					onKeyUp={(e) => {
						if (e.key.startsWith("Arrow")) pick(live);
					}}
				/>
				{dropper ? (
					<button
						type="button"
						className="color-dropper"
						data-testid={`color-dropper-${name}`}
						title="화면에서 색 집기"
						aria-label="화면에서 색 집기"
						onClick={() => {
							void new dropper().open().then(
								(r) => {
									const hex = normalHex(r.sRGBHex);
									if (hex) pick(hex);
								},
								() => {},
							);
						}}
					>
						<PipetteIcon />
					</button>
				) : null}
			</div>
			<label className="color-hex">
				<span>Hex</span>
				<input
					className="insp-input mono"
					data-testid={`color-hex-${name}`}
					value={draft}
					maxLength={7}
					onChange={(e) => setDraft(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key !== "Enter") return;
						e.preventDefault();
						const hex = normalHex(draft);
						if (hex) {
							pick(hex);
							close();
						} else setDraft(live);
					}}
				/>
			</label>
			{recent.length > 0 ? (
				<div className="color-group">
					<small>내 색상</small>
					<div className="color-swatches" data-testid={`color-recent-${name}`}>
						{recent.map((c) => swatch(c))}
					</div>
				</div>
			) : null}
			<div className="color-group">
				<small>견본</small>
				<div className="color-swatches">
					{SWATCHES.map((c) => swatch(c, `color-swatch-${name}-${c.slice(1)}`))}
				</div>
			</div>
		</div>
	);
}

export function ColorPicker({
	name,
	label,
	value,
	onPick,
	asks,
}: ColorPickerProps) {
	const hex = value.slice(0, 7).toUpperCase();
	const checks = useDraftChecks({
		other: asks ? asks(hex === "#FFFFFF" ? "#000000" : "#FFFFFF") : null,
	});
	// dimmed when the asked colour is refused: a sign, not a gate, as the picked colour is free; the editor holds
	// back only the batch the daemon refused (#1534)
	const refusal = checks.refusal("other");
	return (
		<Popover
			face={
				<>
					<span className="color-chip" style={{ backgroundColor: hex }} />
					<span className="mono">{hex}</span>
				</>
			}
			label={label}
			className="color-field"
			align="start"
			float
			data-testid={`color-${name}`}
			{...dimmedProps(refusal)}
		>
			{(close) => (
				<Panel name={name} value={value} onPick={onPick} close={close} />
			)}
		</Popover>
	);
}
