// 반복 배치 of a text or image segment (glossary 워터마크, command `segment.set_repeat`): once, or a staggered grid over
// the canvas with the gap between tiles and the pattern's angle. Each change is one history entry. The defaults
// shown for absent fields are the planner's (WATERMARK_REPEAT_* in packages/core/kinds/builtin.ts).
import type { Segment } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	type DocumentEditor,
	dimmedProps,
	useDraftChecks,
} from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import { num } from "@/shared/lib/json-value.ts";
import { NumberInput } from "./inputs.tsx";

const SPACING_MIN = 12;
const SPACING_MAX = 4000;

export function RepeatFields({
	segment,
	editor,
	spacingDefault,
	angleDefault,
}: {
	segment: Segment;
	editor: DocumentEditor;
	spacingDefault: number;
	angleDefault: number;
}) {
	const props = segment.props;
	const mode = props.repeat_mode === "grid" ? "grid" : "none";
	const spacing = num(props.repeat_spacing, spacingDefault);
	const angle = num(props.repeat_angle, angleDefault);
	const command = (fields: { readonly [key: string]: Json }): CommandJson => ({
		type: "segment.set_repeat",
		params: { segment_id: segment.id, props: fields },
	});
	const set = (fields: { readonly [key: string]: Json }, label: string) =>
		void editor.apply(command(fields), label);
	const spacingOf = (value: number) => ({
		repeat_spacing: Math.min(SPACING_MAX, Math.max(SPACING_MIN, value)),
	});
	const angleOf = (value: number) => ({
		repeat_angle: Math.min(180, Math.max(-180, value)),
	});
	// a CapCut draft project: the other 배치 choice, as picking it sends it (#1534)
	const other = mode === "grid" ? "none" : "grid";
	const checks = useDraftChecks({ [other]: command({ repeat_mode: other }) });
	const refusal = checks.refusal(other);
	return (
		<details className="insp-section" data-testid="repeat-fields">
			<summary>반복 배치</summary>
			<div className="insp-section-body">
				<dl className="insp-group">
					<div className="insp-row insp-edit insp-wide">
						<dt>
							<label htmlFor="fld-repeat_mode">배치</label>
						</dt>
						<dd className="insp-edit-cell">
							<select
								id="fld-repeat_mode"
								className="insp-select"
								data-testid="repeat-mode"
								value={mode}
								{...dimmedProps(refusal)}
								onChange={(event) => {
									const next = event.currentTarget.value;
									if (checks.blocked(next)) return;
									set({ repeat_mode: next }, "반복 배치 바꾸기");
								}}
							>
								<option value="none" disabled={other === "none" && !!refusal}>
									없음
								</option>
								<option value="grid" disabled={other === "grid" && !!refusal}>
									반복
								</option>
							</select>
						</dd>
					</div>
					{mode === "grid" ? (
						<>
							<div className="insp-row insp-edit">
								<dt>
									<label htmlFor="fld-repeat_spacing">간격</label>
								</dt>
								<dd className="insp-edit-cell">
									<span className="insp-number">
										<NumberInput
											name="repeat_spacing"
											label="반복 간격"
											value={spacing}
											step={10}
											onCommit={(value) =>
												set(spacingOf(value), "반복 간격 바꾸기")
											}
											asks={(value) => command(spacingOf(value))}
										/>
										<span className="insp-unit">px</span>
									</span>
								</dd>
							</div>
							<div className="insp-row insp-edit">
								<dt>
									<label htmlFor="fld-repeat_angle">각도</label>
								</dt>
								<dd className="insp-edit-cell">
									<span className="insp-number">
										<NumberInput
											name="repeat_angle"
											label="반복 각도"
											value={angle}
											step={1}
											onCommit={(value) =>
												set(angleOf(value), "반복 각도 바꾸기")
											}
											asks={(value) => command(angleOf(value))}
										/>
										<span className="insp-unit">deg</span>
									</span>
								</dd>
							</div>
						</>
					) : null}
				</dl>
			</div>
		</details>
	);
}
