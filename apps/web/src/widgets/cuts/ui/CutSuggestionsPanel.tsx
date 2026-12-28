// The 잘라 낼 구간 제안 panel of the left rail (#672, glossary 잘라 낼 구간 제안): pick a recorded segment (a screen recording or a voice
// take), 제안 찾기 runs the daemon job `cuts.suggest` (the words are heard locally; the document does not change),
// and the silence, 군말 and retakes it found are listed in time order. Nothing is cut until the person ticks some
// and presses 적용: the ticked ones go as ONE command batch built by core's `cutCommands` (the same function the CLI
// uses), so it is one history entry and one undo. A retake that differs in a number, a negation or other words is
// only shown, with its reason, and has no tick. The list is screen state: it is not saved in the document.
import {
	CutError,
	type CutSuggestion,
	type CutSuggestions,
	cutCommands,
} from "@fishcut/core/cuts";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { useMemo, useState } from "react";
import { segmentLabel } from "@/entities/project";
import type { DocumentEditor } from "@/features/edit";
import { jobProgressText, runJob } from "@/shared/api";
import { errorMessage, formatTime } from "@/shared/lib";
import { toggled } from "@/shared/lib/toggled.ts";
import { useWork } from "@/shared/lib/use-work.ts";
import { LoaderIcon } from "@/shared/ui";
import { ModelField, useTaskModels } from "@/shared/ui/ModelField.tsx";
import { Select } from "@/shared/ui/Select.tsx";

export interface CutSuggestionsProps {
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
}

const KIND: { readonly [k: string]: string } = {
	silence: "무음",
	filler: "군말",
	retake: "다시 말함",
};
const BLOCKED: { readonly [k: string]: string } = {
	number: "숫자가 다름",
	negation: "부정어가 다름",
	differs: "이름이나 낱말이 다름",
};

/** The segments that play a recorded video or audio file: what can be heard and cut. */
function recorded(doc: VideoDocument): { track: string; seg: Segment }[] {
	return doc.tracks.flatMap((t) =>
		t.segments
			.filter((s) => (s.kind === "video" || s.kind === "audio") && s.source)
			.map((seg) => ({ track: t.name, seg })),
	);
}

export function CutSuggestionsPanel({
	projectId,
	doc,
	editor,
}: CutSuggestionsProps) {
	const segments = useMemo(() => recorded(doc), [doc]);
	const [segmentId, setSegmentId] = useState("");
	const current = segments.find((s) => s.seg.id === segmentId) ?? segments[0];
	const task = useTaskModels("alignment");
	const { busy, error, setError, run } = useWork();
	const [message, setMessage] = useState("");
	const [result, setResult] = useState<CutSuggestions | null>(null);
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

	const show = (next: CutSuggestions | null) => {
		setResult(next);
		setPicked(new Set());
	};
	const find = (segment: Segment) => {
		show(null);
		setMessage("시작");
		return run(async () => {
			const job = await runJob(
				projectId,
				"cuts.suggest",
				{
					segment_id: segment.id,
					...(task.model ? { model: task.model } : {}),
				},
				(j) => setMessage(jobProgressText(j)),
			);
			const r = job.result as unknown as CutSuggestions;
			setResult(r);
			setMessage(
				r.heard_words === 0
					? "말소리를 찾지 못했습니다"
					: `${r.suggestions.length}개 제안`,
			);
		});
	};

	const apply = async () => {
		if (!result || picked.size === 0) return;
		setError(null);
		try {
			const plan = cutCommands(doc, result, [...picked]);
			const done = await editor.apply(plan.commands, "잘라 낼 구간 제안 적용");
			if (!done) return;
			setMessage(
				`${plan.picked.length}개를 잘랐습니다 (${formatTime(plan.removed_us)}), 되돌리기 한 번이면 돌아갑니다`,
			);
			show({
				...result,
				suggestions: result.suggestions.filter(
					(s) => !plan.picked.includes(s.id),
				),
			});
		} catch (e) {
			setError(e instanceof CutError ? e.message : errorMessage(e));
		}
	};

	const selectable = result?.suggestions.filter((s) => s.selectable) ?? [];
	const row = (s: CutSuggestion) => (
		<li
			key={s.id}
			className={`cut-row is-${s.kind}${s.selectable ? "" : " is-shown"}`}
			data-testid={`cut-${s.id}`}
			data-kind={s.kind}
			data-from-us={s.from_us}
			data-to-us={s.to_us}
			data-selectable={s.selectable}
		>
			<label>
				<input
					type="checkbox"
					data-testid={`cut-pick-${s.id}`}
					disabled={!s.selectable}
					checked={picked.has(s.id)}
					onChange={() => setPicked((p) => toggled(p, s.id))}
				/>
				<span className="cut-kind">{KIND[s.kind] ?? s.kind}</span>
				<span className="cut-time mono">
					{formatTime(s.from_us)} - {formatTime(s.to_us)}
				</span>
			</label>
			<small className="dim cut-words">
				{s.words.join(" ")}
				{s.kept_words ? ` / 다시: ${s.kept_words.join(" ")}` : ""}
				{s.selectable ? "" : ` (보기만: ${BLOCKED[s.blocked ?? "differs"]})`}
			</small>
		</li>
	);

	return (
		<section
			className="cuts-panel reference-panel"
			aria-label="잘라 낼 구간 제안"
			data-testid="cuts"
		>
			<header className="studio-layers-head">
				<b>잘라 낼 구간 제안</b>
			</header>
			{segments.length === 0 ? (
				<p className="review-empty dim">
					타임라인에 녹화한 영상이나 소리가 없습니다
				</p>
			) : (
				<>
					<div className="reference-analysis">
						<Select
							label={<span>조각</span>}
							data-testid="cuts-segment"
							value={current?.seg.id ?? ""}
							onPick={(id) => {
								setSegmentId(id);
								show(null);
							}}
							options={segments.map(({ track, seg }) => [
								seg.id,
								`${track}: ${formatTime(seg.at_us)} ${segmentLabel(doc, seg)}`,
							])}
						/>
						<ModelField
							task={task}
							label="듣는 모델"
							data-testid="cuts-model"
						/>
						<button
							type="button"
							data-testid="cuts-suggest"
							disabled={busy}
							onClick={() => current && void find(current.seg)}
						>
							{busy ? (
								<>
									<LoaderIcon spinning inline size={12} /> 듣는 중
								</>
							) : (
								"제안 찾기"
							)}
						</button>
						<small
							className={error ? "reference-error" : "dim"}
							data-testid="cuts-status"
							role="status"
						>
							{error ?? message}
						</small>
					</div>
					{result && result.suggestions.length > 0 ? (
						<>
							<div className="cuts-actions">
								<button
									type="button"
									data-testid="cuts-pick-all"
									onClick={() =>
										setPicked(new Set(selectable.map((s) => s.id)))
									}
								>
									고를 수 있는 것 모두
								</button>
								<button
									type="button"
									data-testid="cuts-pick-none"
									onClick={() => setPicked(new Set())}
								>
									모두 해제
								</button>
								<button
									type="button"
									className="cuts-apply"
									data-testid="cuts-apply"
									disabled={picked.size === 0}
									onClick={() => void apply()}
								>
									고른 {picked.size}개 자르기
								</button>
							</div>
							<ul
								className="cuts-list"
								data-testid="cuts-list"
								aria-label="잘라 낼 구간 제안 목록"
							>
								{result.suggestions.map(row)}
							</ul>
						</>
					) : null}
				</>
			)}
		</section>
	);
}
