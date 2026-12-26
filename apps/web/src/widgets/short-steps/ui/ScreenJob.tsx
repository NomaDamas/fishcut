// The screen step of a frame whose screen one job draws (glossary 만들기 단계, #947 row 53): Manim 도식 (manim-dark:
// `manim.render` of the frame's Manim folder, after the narration because the diagram's clock is read from the
// words) or 컴포지션 (canvas, product-stage: `composition.render` of the frame's composition folder, then
// `composition.rerender` into the same segment after the HTML is edited). The scene or HTML itself is written by the
// person or the AI in the project folder; this step only starts the job, which places its own placeholder and clip
// through history like the CLI's `job manim.render` / `job composition.render`.
import type { VideoDocument } from "@fishcut/core/document";
import { CAPABILITIES } from "@fishcut/core/providers/capabilities";
import type { Frame } from "@fishcut/core/templates";
import { useState } from "react";
import type { DocumentEditor } from "@/features/edit";
import { runJob } from "@/shared/api";
import { Button } from "@/shared/ui";
import { ModelField, useTaskModels } from "@/shared/ui/ModelField.tsx";
import {
	compositionJob,
	manimParams,
	screenJobSegments,
} from "../lib/short.ts";
import { useRun } from "./use-run.ts";

/**
 * What one ScreenJob remembers (#1736): the model picked and the run's progress and error. The panel keeps it, so a step
 * that folds (it finished, or another one opened) loses nothing.
 */
export const useScreenJobState = () => ({
	picked: useState(""),
	...useRun(),
});
export type ScreenJobState = ReturnType<typeof useScreenJobState>;

export interface ScreenJobProps {
	projectId: string;
	doc: VideoDocument;
	frame: Frame;
	editor: DocumentEditor;
	kind: "manim" | "composition";
	state: ScreenJobState;
	/** Manim needs the narration first: the clip runs as long as the video and its cues are word times. */
	ready: boolean;
}

export function ScreenJob({
	projectId,
	doc,
	frame,
	editor,
	kind,
	state,
	ready,
}: ScreenJobProps) {
	const { run } = state;
	const task = useTaskModels(
		kind === "manim"
			? CAPABILITIES.visualManim
			: CAPABILITIES.visualComposition,
		state.picked,
	);
	const model = task.model || undefined;

	const placed = screenJobSegments(doc, frame, kind);
	const folder = kind === "manim" ? frame.manim?.dir : frame.composition?.dir;
	const file =
		kind === "manim" ? "scene.py" : (frame.composition?.entry ?? "index.html");
	const label = kind === "manim" ? "Manim 도식" : "컴포지션";

	const start = () =>
		state.start(`${label} 만드는 중`, `${label} 완료`, async (say) => {
			if (kind === "manim") {
				// drawing again replaces the diagram: the old clip goes in one entry, the job adds the new one
				if (placed.length > 0)
					await editor.apply(
						placed.map((s) => ({
							type: "segment.delete",
							params: { segment_id: s.id, dependents: "keep" },
						})),
						"Manim 도식 지우기",
					);
				await runJob(
					projectId,
					"manim.render",
					manimParams(frame, model),
					say(`${label} 그리는 중`),
				);
				return;
			}
			// a composition built by a tool (list-card) is made from the project's inputs and the words first
			if (frame.composition?.tool)
				await runJob(
					projectId,
					"composition.build",
					{ frame: frame.id },
					say(`${label} 폴더 만드는 중`, 0, 0.5),
				);
			const job = compositionJob(doc, frame, model);
			await runJob(
				projectId,
				job.type,
				job.params,
				say(`${label} 렌더하는 중`),
			);
		});

	const again = placed.length > 0;
	return (
		<>
			<p className="dim step-hint">
				{kind === "manim"
					? `프로젝트의 ${folder}/scene.py(장면 Main)를 사람이나 AI가 쓰면 화면 전체에 그립니다. 나레이션의 단어 시각을 시계로 읽으므로 나레이션 다음에 그립니다.`
					: frame.composition?.tool
						? `프로젝트의 입력 파일과 나레이션의 단어 시각으로 ${folder}/를 만들고 HyperFrames로 렌더해 화면에 넣습니다. 나레이션 다음에 누릅니다.`
						: `프로젝트의 ${folder}/${file}을 HyperFrames로 렌더해 화면에 넣습니다. HTML을 고친 뒤에는 같은 자리에 다시 만듭니다.`}
			</p>
			<ModelField
				task={task}
				label="모델"
				labelClass="step-field"
				className="insp-input"
				data-testid={`${kind}-model`}
			/>
			<Button
				className={again ? undefined : "step-primary"}
				data-testid={`${kind}-run`}
				disabled={run.busy || !ready}
				title={ready ? "" : "나레이션을 먼저 만드세요"}
				onClick={() => void start()}
			>
				{kind === "manim"
					? `Manim 도식 ${again ? "다시 " : ""}그리기`
					: again
						? "컴포지션 다시 만들기"
						: "컴포지션 렌더"}
			</Button>
			<div
				className="step-status"
				data-testid={`${kind}-status`}
				data-state={
					run.busy ? "busy" : run.error ? "failed" : again ? "done" : "none"
				}
			>
				{run.busy ? <progress max={1} value={run.progress} /> : null}
				<span className={run.error ? "warn" : "dim"}>
					{run.error ??
						(run.message ||
							(again
								? `${label} ${placed.length}개`
								: ready
									? "아직 없음"
									: "나레이션을 먼저 만드세요"))}
				</span>
			</div>
		</>
	);
}
