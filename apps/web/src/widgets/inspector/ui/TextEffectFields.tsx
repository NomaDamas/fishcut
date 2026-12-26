// The effect rows of the 글자 section (#1162, glossary 그림자, 글자 발광, 글자 서식): 상자 (box colour and corner radius),
// 그림자 (colour, distance, angle, blur) and 글자 발광 (colour, size). A row's checkbox turns the effect on with
// readable defaults or off (its fields set to null); every change is one text.set_style, one history entry. Below
// them "내 프리셋으로 저장" keeps this text's look (every field but the words and the 글자 조합 ties) in the daemon's
// data folder at one click, no dialog (glossary 내 프리셋), listed by the 글자 tool.
import type { Json } from "@fishcut/core/kernel";
import {
	TEXT_GLOW_SIZE_DEFAULT,
	TEXT_SHADOW_DEFAULTS,
} from "@fishcut/core/kinds";
import { useState } from "react";
import { myPresetsVersion } from "@/entities/text-style";
import { type DraftCase, DraftCheckbox, lookOf } from "@/features/edit";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { num } from "@/shared/lib/json-value.ts";
import { ColorPicker } from "./ColorPicker.tsx";
import { NumberInput } from "./inputs.tsx";

type Props = { readonly [field: string]: Json };

/** The picker shows #RRGGBB; a colour with alpha keeps its alpha only until a new colour is picked. */
const hex6 = (v: Json | undefined, fallback: string) =>
	typeof v === "string" ? v.slice(0, 7) : fallback;

/** What turning an effect on puts in (CapCut식 starting values), and the fields turning it off clears. */
const EFFECTS = {
	background: {
		on: { background: "#000000B3", background_radius: 12 },
		off: {
			background: null,
			background_pad_x: null,
			background_pad_y: null,
			background_radius: null,
		},
	},
	shadow: {
		on: { shadow_color: "#000000B3" },
		off: {
			shadow_color: null,
			shadow_blur: null,
			shadow_distance: null,
			shadow_angle: null,
		},
	},
	glow: {
		on: { glow_color: "#4DD9FF" },
		off: { glow_color: null, glow_size: null },
	},
} as const;

export interface TextEffectFieldsProps {
	props: Props;
	/** One text.set_style with these fields. */
	set(fields: { [field: string]: Json }, label: string): void;
	/** What `set` sends for these fields (what a CapCut draft project is asked about, #1534). */
	commandsOf?(fields: { [field: string]: Json }): DraftCase;
}

function Toggle({
	id,
	label,
	on,
	onChange,
	commandsOf,
}: {
	id: string;
	label: string;
	on: boolean;
	onChange(on: boolean): void;
	commandsOf(on: boolean): DraftCase;
}) {
	return (
		<label className="insp-effect-toggle" htmlFor={`fld-effect-${id}`}>
			<DraftCheckbox
				id={`fld-effect-${id}`}
				data-testid={`text-effect-${id}`}
				checked={on}
				commandsOf={commandsOf}
				onCheck={onChange}
			/>
			<span>{label}</span>
		</label>
	);
}

function Num({
	name,
	label,
	value,
	unit,
	min,
	max,
	onCommit,
	asks,
}: {
	name: string;
	label: string;
	value: number;
	unit: string;
	min: number;
	max: number;
	onCommit(v: number): void;
	/** What a commit sends for a value (clamped), for the draft check (#1534). */
	asks(v: number): DraftCase;
}) {
	const clamp = (v: number) => Math.min(max, Math.max(min, v));
	return (
		<div className="insp-effect-num">
			<label htmlFor={`fld-${name}`}>{label}</label>
			<span className="insp-number">
				<NumberInput
					name={name}
					label={label}
					value={Math.round(value * 10) / 10}
					step={1}
					onCommit={(v) => onCommit(clamp(v))}
					asks={(v) => asks(clamp(v))}
				/>
				<span className="insp-unit">{unit}</span>
			</span>
		</div>
	);
}

/** Each effect row of the screen: the colour field and the number fields shown while the effect is on. */
const EFFECT_ROWS: readonly {
	id: keyof typeof EFFECTS;
	label: string;
	color: { field: string; label: string; fallback: string };
	nums: readonly {
		field: string;
		label: string;
		unit: string;
		min: number;
		max: number;
		fallback(size: number): number;
	}[];
}[] = [
	{
		id: "background",
		label: "상자",
		color: { field: "background", label: "상자 색", fallback: "#000000" },
		nums: [
			{
				field: "background_radius",
				label: "모서리",
				unit: "px",
				min: 0,
				max: 500,
				fallback: () => 0,
			},
		],
	},
	{
		id: "shadow",
		label: "그림자",
		color: { field: "shadow_color", label: "그림자 색", fallback: "#000000" },
		nums: [
			{
				field: "shadow_distance",
				label: "거리",
				unit: "px",
				min: 0,
				max: 500,
				fallback: (size) => size * TEXT_SHADOW_DEFAULTS.distance,
			},
			{
				field: "shadow_angle",
				label: "각도",
				unit: "°",
				min: -180,
				max: 180,
				fallback: () => TEXT_SHADOW_DEFAULTS.angle,
			},
			{
				field: "shadow_blur",
				label: "흐림",
				unit: "px",
				min: 0,
				max: 500,
				fallback: (size) => size * TEXT_SHADOW_DEFAULTS.blur,
			},
		],
	},
	{
		id: "glow",
		label: "글자 발광",
		color: { field: "glow_color", label: "발광 색", fallback: "#4DD9FF" },
		nums: [
			{
				field: "glow_size",
				label: "크기",
				unit: "px",
				min: 0,
				max: 500,
				fallback: (size) => size * TEXT_GLOW_SIZE_DEFAULT,
			},
		],
	},
];

export function TextEffectFields({
	props,
	set,
	commandsOf = () => null,
}: TextEffectFieldsProps) {
	const size = num(props.font_size, 96);
	return (
		<div className="insp-effects" data-testid="text-effect-fields">
			{EFFECT_ROWS.map(({ id, label, color, nums }) => (
				<div key={id} className="insp-effect" data-field={`props.${id}`}>
					<Toggle
						id={id}
						label={label}
						on={typeof props[color.field] === "string"}
						commandsOf={(on) =>
							commandsOf(on ? EFFECTS[id].on : EFFECTS[id].off)
						}
						onChange={(on) =>
							set(
								on ? EFFECTS[id].on : EFFECTS[id].off,
								`${label} ${on ? "켜기" : "끄기"}`,
							)
						}
					/>
					{typeof props[color.field] === "string" ? (
						<div className="insp-effect-body">
							<ColorPicker
								name={id}
								label={color.label}
								value={hex6(props[color.field], color.fallback)}
								onPick={(hex) =>
									set({ [color.field]: hex }, `${label} 색 바꾸기`)
								}
								asks={(hex) => commandsOf({ [color.field]: hex })}
							/>
							{nums.map((n) => (
								<Num
									key={n.field}
									name={n.field}
									asks={(v) => commandsOf({ [n.field]: v })}
									label={n.label}
									value={num(props[n.field], n.fallback(size))}
									unit={n.unit}
									min={n.min}
									max={n.max}
									onCommit={(v) =>
										set({ [n.field]: v }, `${label} ${n.label} 바꾸기`)
									}
								/>
							))}
						</div>
					) : null}
				</div>
			))}
		</div>
	);
}

/** A saved preset's name: the text's first line, cut to 20 letters ("내 프리셋" for a text with no words). */
export function presetLabel(text: unknown): string {
	const line =
		typeof text === "string" ? (text.split("\n")[0] ?? "").trim() : "";
	const letters = [...line];
	return letters.length === 0
		? "내 프리셋"
		: letters.length > 20
			? `${letters.slice(0, 20).join("")}…`
			: line;
}

/**
 * "내 프리셋으로 저장" (CapCut식 동작): one click keeps this text's look in the daemon's 내 프리셋 store at once, no
 * dialog, named after the text's words; the status line says so. Saving is not an edit (no history entry).
 */
export function SaveMyPreset({ props }: { props: Props }) {
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const [error, setError] = useState<string | null>(null);
	const save = async () => {
		setBusy(true);
		setError(null);
		try {
			const p = await daemon.saveMyPreset(
				presetLabel(props.text),
				lookOf(props),
			);
			myPresetsVersion.set((v) => v + 1);
			setMessage(`"${p.label}"을 내 프리셋에 저장했습니다`);
		} catch (e) {
			setError(errorMessage(e));
			setMessage("");
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="insp-save-preset">
			<button
				type="button"
				className="insp-btn"
				data-testid="my-preset-save"
				disabled={busy}
				onClick={() => void save()}
			>
				내 프리셋으로 저장
			</button>
			{error || message ? (
				<small
					className={error ? "reference-error" : "dim"}
					data-testid="my-preset-status"
					role="status"
				>
					{error ?? message}
				</small>
			) : null}
		</div>
	);
}
