// The 애니메이션 tab (CapCut식, #1167, apps/web/README.md "속성"): 인, 아웃, 조합 sub-tabs, a grid of preset cards
// where a click applies at once (one segment.animate, one history step; the picked card is lit, 없음 takes the slot
// off), and under it the 길이 slider and seconds field of the picked preset (a drag is one gesture). The presets are
// Fishcut's own data (packages/core/kinds/segment-animations.json), local, nothing to download. The sub-tabs stay
// pinned while the grid scrolls under them, and a card's name wraps to two lines rather than being cut.

import type { Segment } from "@fishcut/core/document";
import { type AnimationSlot, animationPresets } from "@fishcut/core/kinds";
import { type ReactNode, useState } from "react";
import {
	ANIMATION_MIN_US,
	ANIMATION_TABS,
	animateCommand,
	animationLengthCommand,
	animationOf,
	type DocumentEditor,
	DraftButton,
} from "@/features/edit";
import { NoneIcon, Tabs } from "@/shared/ui";
import { animationGlyph } from "./animation-glyph.ts";
import { SliderRow } from "./SliderRow.tsx";

const seconds = (us: number) => Number((us / 1e6).toFixed(1));

export function AnimationPanel({
	segment,
	editor,
	children,
}: {
	segment: Segment;
	editor: DocumentEditor;
	/** Shown under the presets (a text's 글자 등장 rows). */
	children?: ReactNode;
}) {
	const [slot, setSlot] = useState<AnimationSlot>("in");
	const picked = animationOf(segment, slot);
	const pick = (preset: string | null) =>
		void editor.apply(
			animateCommand(segment.id, slot, preset),
			preset === null ? "애니메이션 빼기" : "애니메이션 넣기",
		);
	const min = seconds(ANIMATION_MIN_US);
	return (
		<div className="anim-panel" data-testid="animation-panel">
			<div className="anim-head">
				<Tabs<AnimationSlot>
					look="segmented"
					ariaLabel="애니메이션 종류"
					value={slot}
					onValueChange={setSlot}
					items={ANIMATION_TABS.map((t) => ({
						id: t.slot,
						label: t.label,
						testId: `animation-tab-${t.slot}`,
						marked: animationOf(segment, t.slot) !== undefined,
					}))}
				/>
			</div>
			<fieldset className="anim-grid" aria-label="애니메이션 프리셋">
				{[undefined, ...animationPresets(slot)].map((p) => {
					const id = p?.id ?? "none";
					const on = p ? picked?.preset === p.id : picked === undefined;
					const Glyph = p ? animationGlyph(slot, p) : NoneIcon;
					return (
						<DraftButton
							key={id}
							className={`anim-card${on ? " is-on" : ""}`}
							aria-pressed={on}
							data-testid={`animation-preset-${slot}-${id}`}
							title={p?.label ?? "없음"}
							commands={
								on ? null : animateCommand(segment.id, slot, p?.id ?? null)
							}
							onPress={() => {
								if (!on) pick(p?.id ?? null);
							}}
						>
							<span className="anim-thumb" aria-hidden="true">
								<Glyph size={22} />
							</span>
							<span className="anim-name">{p?.label ?? "없음"}</span>
						</DraftButton>
					);
				})}
			</fieldset>
			{picked ? (
				<div className="insp-section-body">
					<dl className="insp-group">
						<SliderRow
							editor={editor}
							segment={segment}
							name={`animation_${slot}_us`}
							label="길이"
							entry="애니메이션 길이 바꾸기"
							stored={picked.duration_us}
							shown={seconds(picked.duration_us)}
							step={0.1}
							unit="s"
							span={{
								min,
								max: Math.max(min, seconds(segment.duration_us)),
								step: 0.1,
							}}
							commandsAt={(shown) =>
								animationLengthCommand(segment, slot, shown * 1e6)
							}
							className="anim-length"
						/>
					</dl>
				</div>
			) : null}
			{children}
		</div>
	);
}
