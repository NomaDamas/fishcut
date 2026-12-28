// The inspector's slider row and the three ways a slider edits, the same for every field that has one.
import type { Segment } from "@fishcut/core/document";
import type { ReactNode } from "react";
import {
	type DocumentEditor,
	dimmedProps,
	useDraftChecks,
} from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import {
	NumberInput,
	RangeInput,
	type Slide,
	type SliderSpan,
} from "./inputs.tsx";

/**
 * What a slider sends, from one command builder (the shown value -> commands): a drag is one gesture built on the
 * document as it was when the drag began, and arrow-key steps fold into one entry (`key` names the run).
 */
export const slideOf = (
	editor: DocumentEditor,
	key: string,
	label: string,
	commandsAt: (shown: number) => CommandJson | CommandJson[],
): Slide => ({
	begin() {
		const gesture = editor.gesture(label);
		return {
			update: (shown) => gesture.update(commandsAt(shown)),
			commit: () => void gesture.commit(),
			cancel: () => void gesture.cancel(),
		};
	},
	step: (shown) => editor.runEdit(key, commandsAt(shown), label),
});

/** A whole-width row: label and tools (keyframe toggle, aspect lock) over a slider and its number field. */
export function SliderRow({
	editor,
	segment,
	name,
	label,
	entry = `${label} 바꾸기`,
	stored,
	shown,
	step,
	unit,
	span,
	top = span?.max,
	commandsAt,
	tools,
	dim,
	className,
}: {
	editor: DocumentEditor;
	segment: Segment;
	name: string;
	label: string;
	/** The history entry's name. */
	entry?: string;
	/** The document's value, for the tests. */
	stored: number;
	shown: number;
	step: number;
	unit: string;
	span: SliderSpan | undefined;
	/** The highest value the number field takes, when it is above the slider's. */
	top?: number;
	/**
	 * What a commit of a value sends (a typed value is one entry). A CapCut draft project is asked about the value one
	 * step from where it is, up, or down at the top (#1534). A slider at its neutral value is asked about neutral plus
	 * one step, so a slider whose every other value is refused shows dimmed.
	 */
	commandsAt: (shown: number) => CommandJson | CommandJson[];
	tools?: ReactNode;
	dim?: boolean;
	className?: string;
}) {
	const by = span?.step ?? step;
	const up = top === undefined || shown + by <= top;
	const checks = useDraftChecks({
		step: commandsAt(up ? shown + by : shown - by),
	});
	// dimmed only: the step asked stands for the row, not for every value. A drag, an arrow key or a typed value
	// still goes out, so the way to "off" stays open for a value CapCut ignores (0 or the neutral value is always
	// written, #1482); the editor holds back a batch the daemon already refused and the commit guard judges the rest
	const refusal = checks.refusal("step");
	return (
		<div
			className={`insp-row insp-slider-row${className ? ` ${className}` : ""}${dim ? " is-default" : ""}`}
			data-field={`props.${name}`}
			{...dimmedProps(refusal)}
		>
			<dt>
				<label htmlFor={`fld-${name}`}>{label}</label>
				{tools ? <span className="insp-row-tools">{tools}</span> : null}
			</dt>
			<dd
				className="insp-slider-cell"
				data-value={String(Number(stored.toFixed(6)))}
			>
				{span ? (
					<RangeInput
						name={name}
						label={label}
						shown={shown}
						span={span}
						slide={slideOf(
							editor,
							`slider:${segment.id}:${name}`,
							entry,
							commandsAt,
						)}
					/>
				) : null}
				<span className="insp-number">
					<NumberInput
						name={name}
						label={label}
						value={shown}
						step={step}
						onCommit={(v) => void editor.apply(commandsAt(v), entry)}
					/>
					{unit ? <span className="insp-unit">{unit}</span> : null}
				</span>
			</dd>
		</div>
	);
}
