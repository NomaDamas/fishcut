// The 글자 section of the inspector (CapCut식 글자 속성, #1143): the words, then the glyph fields of the text asset.
//   - 글자 내용 (TextContentBox): what is typed shows on the canvas and the segment name at once; the typing is one daemon gesture,
//     so leaving the box (or Cmd/Ctrl+Enter) keeps it as ONE history entry and Escape drops it (#1010).
//   - 글꼴 (the families the daemon has), 글꼴 크기 (slider, number with arrows), 패턴 B / I / U, 대소문자 TT tt Tt,
//     색상 (ColorPicker), 문자 간격, 줄 간격, 정렬 (six buttons: left, center, right for `align`, then top, middle,
//     bottom for `vertical_align`): each change is one text.set_style (a slider drag is one gesture).
//   - 상자, 그림자, 글자 발광 (TextEffectFields.tsx, #1162) and "내 프리셋으로 저장".
//   - 글자 서식 프리셋: an "Aa" grid of the presets' looks, 없음 first. A pick changes only the look (colour, outline,
//     box, shadow, glow), never the size or the place (features/edit applyLookProps); the picked one is outlined. The 글자
//     효과 presets are cards of the 글자 tool instead (`group: "effect"`).

import type { Segment, VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { TEXT_FONT_SIZE_DEFAULT } from "@fishcut/core/kinds";
import { nearestWeight } from "@fishcut/core/library/font-sources";
import type { ReactNode } from "react";
import { findAsset } from "@/entities/project";
import {
	findPreset,
	lookBackdrop,
	lookStyle,
	TEXT_LOOK_FIELDS,
	TEXT_STYLE_PRESETS,
	type TextStylePreset,
} from "@/entities/text-style";
import {
	applyLookProps,
	type DocumentEditor,
	DraftButton,
	type DraftCase,
	plainLook,
	setTextStyle,
	useAskWhenNear,
} from "@/features/edit";
import { num, str } from "@/shared/lib/json-value.ts";
import {
	NoneIcon,
	TextBottomIcon,
	TextCenterIcon,
	TextLeftIcon,
	TextMiddleIcon,
	TextRightIcon,
	TextTopIcon,
} from "@/shared/ui";
import { ColorPicker } from "./ColorPicker.tsx";
import { FontField, onlineFont, useOnlineFont } from "./FontField.tsx";
import { NumberInput } from "./inputs.tsx";
import { SliderRow } from "./SliderRow.tsx";
import { TextContentBox } from "./TextContentBox.tsx";
import { SaveMyPreset, TextEffectFields } from "./TextEffectFields.tsx";

export interface TextFieldsProps {
	doc: VideoDocument;
	segment: Segment;
	editor: DocumentEditor;
	/** The open project: online fonts are put in its `fonts/` (FontField.tsx). Absent: no online fonts. */
	projectId?: string;
	/** Font families a text can pick (the daemon's fonts). */
	families: readonly string[];
	/** The families of those that are the library's (never offered online). */
	libraryFamilies?: readonly string[];
}

/** Font size span of the slider (the number field takes the kind's whole range). */
const SIZE_SLIDER = { min: 8, max: 300, step: 1 };
const SIZE_MAX = 1000;
/** A weight at or above this reads as bold; B toggles between these two. */
const BOLD = 700;
const REGULAR = 400;

const CASES: { id: string; face: string; label: string }[] = [
	{ id: "upper", face: "TT", label: "모두 대문자" },
	{ id: "lower", face: "tt", label: "모두 소문자" },
	{ id: "title", face: "Tt", label: "단어 첫 글자만 대문자" },
];
// 정렬 is one row of six buttons (CapCut식 동작): three for the lines across the wrap width (`align`), then three for
// the edge of the block at the text's position (`vertical_align`), each with its icon: text against a side or a frame
// line. `align: "justify"` stays a document value the CLI
// and agents set (text.set_style); it has no button, and with it none of the first three is pressed.
const ALIGNS = [
	{ id: "left", label: "왼쪽 정렬", icon: <TextLeftIcon /> },
	{ id: "center", label: "가운데 정렬", icon: <TextCenterIcon /> },
	{ id: "right", label: "오른쪽 정렬", icon: <TextRightIcon /> },
] as const;
const VERTICAL_ALIGNS = [
	{ id: "top", label: "위 정렬", icon: <TextTopIcon /> },
	{ id: "middle", label: "세로 가운데 정렬", icon: <TextMiddleIcon /> },
	{ id: "bottom", label: "아래 정렬", icon: <TextBottomIcon /> },
] as const;

/** What a preset looks like, as one string (two presets with the same look have the same key). */
const lookKey = (p: TextStylePreset | undefined) =>
	p ? JSON.stringify(TEXT_LOOK_FIELDS.map((f) => p.props[f] ?? null)) : "";

/** One look per distinct preset look (presets that look the same show once, the first in list order). */
function lookPresets(doc: VideoDocument): TextStylePreset[] {
	const seen = new Set<string>();
	return TEXT_STYLE_PRESETS.map((p) => findPreset(p.id, doc) ?? p).filter(
		(p) => {
			if (p.group === "effect") return false;
			const key = lookKey(p);
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		},
	);
}

export function TextFields({
	projectId,
	doc,
	segment,
	editor,
	families,
	libraryFamilies = [],
}: TextFieldsProps) {
	const asset = findAsset(doc, segment.asset_id);
	const props = asset?.props ?? {};
	const preset = str(props.style_preset, "");
	const looks = lookPresets(doc);
	// the preset cards are asked from the first hover or focus of their grid: one case a card (useAskWhenNear)
	const presetsNear = useAskWhenNear();
	// the text's preset may be one the grid shows under another name (same look): that cell is the picked one
	const picked = lookKey(findPreset(preset, doc));
	/** What `set` sends (what a CapCut draft project is asked about, #1534). */
	const sent = (field: string, value: Json) =>
		setTextStyle(segment.id, { [field]: value });
	const set = (field: string, value: Json, label: string) =>
		void editor.apply(sent(field, value), label);
	const size = num(props.font_size, TEXT_FONT_SIZE_DEFAULT);
	const weight = num(props.font_weight, BOLD);
	/** What 굵게 changes the weight to. */
	const otherWeight = weight >= BOLD ? REGULAR : BOLD;
	const color = str(props.color, "#FFFFFF");
	const align = str(props.align, "center");
	const vertical = str(props.vertical_align, "middle");
	const family = str(props.font_family, "Pretendard");
	const online = useOnlineFont({
		projectId,
		segmentId: segment.id,
		editor,
		family,
		weight,
	});
	const source = onlineFont(family, libraryFamilies);
	/** 굵게: an online font gets the served weight nearest the one asked for, put in the project first. */
	const setWeight = (wanted: number, label: string) => {
		if (source) void online.load(source, label, wanted);
		else set("font_weight", wanted, label);
	};
	const spacingOf = (v: number) => Math.min(2, Math.max(-1, v / 100));
	const lineOf = (v: number) =>
		Math.min(4, Math.max(0.5, Number(v.toFixed(3))));
	const toggle = (
		field: string,
		on: boolean,
		testId: string,
		face: ReactNode,
		label: string,
		value: Json,
		pick: () => void = () => set(field, value, label),
		disabled = false,
		commands: DraftCase = sent(field, value),
	) => (
		<DraftButton
			key={testId}
			className={`insp-toggle${on ? " is-on" : ""}`}
			data-testid={testId}
			aria-pressed={on}
			aria-label={label}
			title={label}
			disabled={disabled}
			commands={commands}
			onPress={pick}
		>
			{face}
		</DraftButton>
	);
	return (
		<details className="insp-section" open>
			<summary>글자</summary>
			<div className="insp-section-body">
				<div className="insp-text">
					<TextContentBox
						segmentId={segment.id}
						text={str(props.text, "")}
						editor={editor}
						testId="text-content"
						label="글자 내용"
					/>
				</div>
				<dl className="insp-group">
					<div
						className="insp-row insp-edit insp-wide"
						data-field="props.font_family"
					>
						<dt>
							<label htmlFor="fld-font_family">글꼴</label>
						</dt>
						<dd className="insp-edit-cell insp-font-cell">
							<FontField
								family={family}
								families={families}
								libraryFamilies={libraryFamilies}
								online={{ ...online, enabled: projectId !== undefined }}
								onLocal={(f) => set("font_family", f, "글꼴 바꾸기")}
								asks={(f) => sent("font_family", f)}
							/>
						</dd>
					</div>
				</dl>
				<dl className="insp-group">
					<SliderRow
						editor={editor}
						segment={segment}
						name="font_size"
						label="글꼴 크기"
						stored={size}
						shown={size}
						step={1}
						unit="px"
						span={SIZE_SLIDER}
						top={SIZE_MAX}
						commandsAt={(v) =>
							sent("font_size", Math.min(SIZE_MAX, Math.max(1, v)))
						}
					/>
					<div className="insp-row insp-edit" data-field="props.pattern">
						<dt>패턴</dt>
						<dd className="insp-toggles">
							{toggle(
								"font_weight",
								weight >= BOLD,
								"text-bold",
								"B",
								"굵게",
								otherWeight,
								() => setWeight(otherWeight, "굵게"),
								// an online font with no other weight near it has nothing to toggle to
								source !== undefined &&
									(online.busy ||
										nearestWeight(source, otherWeight) === weight),
								// an online font is loaded first: no command to ask about before that
								source ? null : sent("font_weight", otherWeight),
							)}
							{toggle(
								"italic",
								props.italic === true,
								"text-italic",
								"I",
								"기울임",
								props.italic === true ? null : true,
							)}
							{toggle(
								"underline",
								props.underline === true,
								"text-underline",
								"U",
								"밑줄",
								props.underline === true ? null : true,
							)}
						</dd>
					</div>
					<div className="insp-row insp-edit" data-field="props.text_case">
						<dt>대소문자</dt>
						<dd className="insp-toggles">
							{CASES.map((c) =>
								toggle(
									"text_case",
									props.text_case === c.id,
									`text-case-${c.id}`,
									c.face,
									c.label,
									props.text_case === c.id ? null : c.id,
								),
							)}
						</dd>
					</div>
					<div
						className="insp-row insp-edit insp-wide"
						data-field="props.color"
					>
						<dt>색상</dt>
						<dd className="insp-edit-cell" data-value={color}>
							<ColorPicker
								name="text"
								label="글자 색"
								value={color}
								onPick={(hex) => set("color", hex, "글자 색 바꾸기")}
								asks={(hex) => sent("color", hex)}
							/>
						</dd>
					</div>
					<div className="insp-row insp-edit" data-field="props.letter_spacing">
						<dt>
							<label htmlFor="fld-letter_spacing">문자 간격</label>
						</dt>
						<dd className="insp-edit-cell">
							<span className="insp-number">
								<NumberInput
									name="letter_spacing"
									value={Math.round(num(props.letter_spacing, 0) * 100)}
									step={1}
									onCommit={(v) =>
										set("letter_spacing", spacingOf(v), "문자 간격 바꾸기")
									}
									asks={(v) => sent("letter_spacing", spacingOf(v))}
								/>
								<span className="insp-unit">%</span>
							</span>
						</dd>
					</div>
					<div className="insp-row insp-edit" data-field="props.line_height">
						<dt>
							<label htmlFor="fld-line_height">줄 간격</label>
						</dt>
						<dd className="insp-edit-cell">
							<span className="insp-number">
								<NumberInput
									name="line_height"
									value={Number(num(props.line_height, 1.2).toFixed(2))}
									step={0.1}
									onCommit={(v) =>
										set("line_height", lineOf(v), "줄 간격 바꾸기")
									}
									asks={(v) => sent("line_height", lineOf(v))}
								/>
								<span className="insp-unit">배</span>
							</span>
						</dd>
					</div>
					<div
						className="insp-row insp-edit insp-wide insp-stack-row"
						data-field="props.align"
					>
						<dt>정렬</dt>
						<dd className="insp-toggles insp-align-six">
							{ALIGNS.map(({ id, label, icon }) =>
								toggle(
									"align",
									align === id,
									`text-align-${id}`,
									icon,
									label,
									id,
								),
							)}
							<span className="insp-toggles-gap" aria-hidden="true" />
							{VERTICAL_ALIGNS.map(({ id, label, icon }) =>
								toggle(
									"vertical_align",
									vertical === id,
									`text-valign-${id}`,
									icon,
									label,
									// middle is the default: it is stored as no field
									id === "middle" ? null : id,
								),
							)}
						</dd>
					</div>
				</dl>
				<TextEffectFields
					props={props}
					set={(fields, label) =>
						void editor.apply(setTextStyle(segment.id, fields), label)
					}
					commandsOf={(fields) => setTextStyle(segment.id, fields)}
				/>
				<div className="insp-presets" data-field="props.style_preset">
					<small>글자 서식 프리셋</small>
					<fieldset
						className="preset-grid"
						data-testid="text-presets"
						aria-label="글자 서식 프리셋"
						{...presetsNear.props}
					>
						<DraftButton
							className={`preset-cell is-none${preset === "" ? " is-on" : ""}`}
							data-testid="text-preset-none"
							aria-pressed={preset === ""}
							aria-label="없음"
							title="없음: 흰 글자, 외곽선과 상자 없음"
							commands={presetsNear.asking ? plainLook(segment.id) : null}
							onPress={() =>
								void editor.apply(plainLook(segment.id), "글자 서식 없음")
							}
						>
							<NoneIcon size={18} />
						</DraftButton>
						{looks.map((p) => (
							<DraftButton
								key={p.id}
								className={`preset-cell${picked === lookKey(p) ? " is-on" : ""}`}
								data-testid={`text-preset-${p.id}`}
								data-backdrop={lookBackdrop(p.props)}
								aria-pressed={picked === lookKey(p)}
								aria-label={p.label}
								title={p.label}
								commands={
									presetsNear.asking
										? applyLookProps(segment.id, p.id, p.props)
										: null
								}
								onPress={() =>
									void editor.apply(
										applyLookProps(segment.id, p.id, p.props),
										"글자 서식 적용",
									)
								}
							>
								<span style={lookStyle(p.props)}>Aa</span>
							</DraftButton>
						))}
					</fieldset>
				</div>
				<SaveMyPreset props={props} />
			</div>
		</details>
	);
}
