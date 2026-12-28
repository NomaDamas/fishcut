// 격자 and 안내선 (glossary, #2595) of the project, in the 속성 panel with nothing picked: the grid's kind and its numbers,
// and every placed line with its place and its name. The same edits by the pointer are on the preview (widgets/preview,
// GuideLayer and Rulers); this list is where a line gets a name, and it works without the pointer.
import {
	GRID_COUNT_MAX,
	GRID_PRESETS,
	GRID_SQUARE_MIN,
	type GridMargin,
	type GridPreset,
	GUIDE_NAME_MAX,
	type Guide,
	type GuideAxis,
	type GuideGrid,
	gridFits,
	gridPresetOf,
	guideSide,
	type VideoDocument,
} from "@fishcut/core/document";
import { useEffect, useRef } from "react";
import type { DocumentEditor } from "@/features/edit";
import {
	addGuide,
	deleteGuide,
	GRID_NAMES,
	newGuideId,
	ownGrid,
	pickedGuide,
	presetGrid,
	setGrid,
	setGuide,
	setGuideView,
} from "@/features/guides";
import { useStore } from "@/shared/lib";
import { Button, PlusIcon, Radio, RadioGroup, TrashIcon } from "@/shared/ui";
import s from "./GuideFields.module.css";
import { NumberInput, useDraftField } from "./inputs.tsx";
import { Section } from "./Section.tsx";

/** What the preview asks for: these fields, on one line's place when it is named. A new object is a new ask. */
export interface GuideAsk {
	readonly id?: string;
}

const MARGINS: readonly [side: keyof GridMargin, name: string][] = [
	["top", "위 여백"],
	["bottom", "아래 여백"],
	["left", "왼쪽 여백"],
	["right", "오른쪽 여백"],
];
const AXES: readonly [axis: GuideAxis, name: string][] = [
	["x", "세로"],
	["y", "가로"],
];

const clamp = (v: number, a: number, b: number) =>
	Math.max(a, Math.min(b, Math.round(v)));

export function GuideFields({
	doc,
	editor,
	ask,
}: {
	doc: VideoDocument;
	editor: DocumentEditor;
	ask: GuideAsk | null;
}) {
	const root = useRef<HTMLDivElement>(null);
	const answered = useRef<GuideAsk | null>(null);
	useEffect(() => {
		if (!ask || answered.current === ask) return;
		answered.current = ask;
		const area = root.current;
		for (const section of area?.querySelectorAll("details") ?? [])
			section.open = true;
		const field = area?.querySelector<HTMLInputElement>(
			ask.id ? `#fld-guide-${CSS.escape(ask.id)}` : '[role="radio"]',
		);
		area?.scrollIntoView({ block: "nearest" });
		field?.focus();
		if (ask.id) field?.select();
	}, [ask]);
	return (
		<div ref={root} data-testid="guide-fields">
			<GridFields doc={doc} editor={editor} />
			<LineFields doc={doc} editor={editor} />
		</div>
	);
}

function GridFields({
	doc,
	editor,
}: {
	doc: VideoDocument;
	editor: DocumentEditor;
}) {
	const { grid, canvas } = doc;
	const longest = Math.max(canvas.width, canvas.height);
	const change = (next: GuideGrid) => {
		if (!gridFits(next, canvas))
			return editor.fail(
				"이 값이면 열과 행이 들어갈 자리가 없습니다. 여백이나 간격을 줄여 주세요",
			);
		setGuideView({ grid: true });
		void editor.apply(setGrid(next), "격자 바꾸기");
	};
	const pick = (kind: GridPreset | "none" | "own") => {
		if (kind === "own") return change(ownGrid(canvas));
		if (kind !== "none") setGuideView({ grid: true, lastGrid: kind });
		void editor.apply(
			presetGrid(kind),
			kind === "none" ? "격자 없애기" : `격자 ${GRID_NAMES[kind]}`,
		);
	};
	const field = (
		name: string,
		label: string,
		value: number,
		max: number,
		min: number,
		next: (v: number) => GuideGrid,
	) => (
		<div className="insp-row" key={name}>
			<dt>{label}</dt>
			<dd className="insp-edit-cell">
				<NumberInput
					name={`grid-${name}`}
					label={label}
					value={value}
					step={1}
					steppers
					onCommit={(v) => change(next(clamp(v, min, max)))}
				/>
			</dd>
		</div>
	);
	return (
		<Section title="격자" testId="grid-fields" closed={!grid}>
			<RadioGroup<GridPreset | "none" | "own">
				look="chip"
				aria-label="격자"
				value={grid ? (gridPresetOf(grid, canvas) ?? "own") : "none"}
				onValueChange={pick}
			>
				<Radio look="chip" value="none" data-testid="grid-none">
					없음
				</Radio>
				{GRID_PRESETS.map((id) => (
					<Radio key={id} look="chip" value={id} data-testid={`grid-${id}`}>
						{GRID_NAMES[id]}
					</Radio>
				))}
				<Radio look="chip" value="own" data-testid="grid-own">
					직접
				</Radio>
			</RadioGroup>
			{grid ? (
				<dl className={s.rows}>
					{grid.kind === "square" ? (
						field(
							"size",
							"칸 크기",
							grid.size,
							longest,
							GRID_SQUARE_MIN,
							(v) => ({
								...grid,
								size: v,
							}),
						)
					) : (
						<>
							{field("columns", "열", grid.columns, GRID_COUNT_MAX, 1, (v) => ({
								...grid,
								columns: v,
							}))}
							{field("rows", "행", grid.rows, GRID_COUNT_MAX, 1, (v) => ({
								...grid,
								rows: v,
							}))}
							{field("gap", "간격", grid.gap, longest, 0, (v) => ({
								...grid,
								gap: v,
							}))}
							{MARGINS.map(([side, name]) =>
								field(side, name, grid.margin[side], longest, 0, (v) => ({
									...grid,
									margin: { ...grid.margin, [side]: v },
								})),
							)}
						</>
					)}
				</dl>
			) : null}
		</Section>
	);
}

function LineFields({
	doc,
	editor,
}: {
	doc: VideoDocument;
	editor: DocumentEditor;
}) {
	const { canvas } = doc;
	const guides = doc.guides ?? [];
	const add = (axis: GuideAxis) => {
		const id = newGuideId();
		setGuideView({ guides: true });
		pickedGuide.set(id);
		const middle = Math.round(guideSide(axis, canvas) / 2);
		void editor.apply(addGuide(id, axis, middle), "안내선 추가");
	};
	return (
		<Section title="안내선" testId="line-fields" closed={guides.length === 0}>
			{guides.length > 0 ? (
				<ul className={s.lines}>
					{guides.map((guide) => (
						<LineRow
							key={guide.id}
							guide={guide}
							side={guideSide(guide.axis, canvas)}
							editor={editor}
						/>
					))}
				</ul>
			) : (
				<p className="look-help">
					「보기」에서 눈금자를 켜고 끌어 놓거나 아래에서 더합니다. 내보낸
					영상에는 나오지 않습니다.
				</p>
			)}
			<div className={s.add}>
				{AXES.map(([axis, name]) => (
					<Button
						key={axis}
						data-testid={`guide-add-${axis}`}
						onClick={() => add(axis)}
					>
						<PlusIcon size={12} />
						{name} 안내선
					</Button>
				))}
			</div>
		</Section>
	);
}

function LineRow({
	guide,
	side,
	editor,
}: {
	guide: Guide;
	side: number;
	editor: DocumentEditor;
}) {
	const { id, axis } = guide;
	const picked = useStore(pickedGuide) === id;
	const kind = axis === "x" ? "세로" : "가로";
	const called = guide.name ? `${guide.name} 안내선` : `${kind} 안내선`;
	const { field } = useDraftField(guide.name ?? "", (typed) => {
		const name = typed.trim().slice(0, GUIDE_NAME_MAX);
		void editor.apply(setGuide(id, { name }), "안내선 이름 바꾸기");
	});
	return (
		<li
			className={s.line}
			data-testid="guide-row"
			data-picked={picked ? "" : undefined}
			onFocus={() => pickedGuide.set(id)}
		>
			<span className={s.kind}>{kind}</span>
			<input
				type="text"
				className="insp-input"
				placeholder="이름"
				maxLength={GUIDE_NAME_MAX}
				aria-label={`${called} 이름`}
				data-testid={`guide-name-${id}`}
				{...field}
			/>
			<NumberInput
				name={`guide-${id}`}
				label={`${called} 위치 (${axis === "x" ? "왼쪽" : "위"}에서 px)`}
				value={guide.at}
				step={1}
				steppers
				onCommit={(v) => {
					const at = clamp(v, 0, side);
					if (at !== guide.at)
						void editor.apply(setGuide(id, { at }), "안내선 옮기기");
				}}
			/>
			<button
				type="button"
				className={s.remove}
				aria-label={`${called} 지우기`}
				title="지우기"
				data-testid={`guide-remove-${id}`}
				onClick={() => void editor.apply(deleteGuide(id), "안내선 지우기")}
			>
				<TrashIcon size={13} />
			</button>
		</li>
	);
}
