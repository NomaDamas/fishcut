// 소리 분리 of the 레퍼런스 panel (#904, glossary 소리 분리): the daemon job `reference.separate` splits the reference's
// sound into 말소리 and 배경음 with a local model (Demucs by default) and, in one history entry, keeps the two files on
// the reference and leaves a 효과음 후보 note at each short sound that jumps out of the 배경음 (the notes list below
// shows them with the other notes on the reference's time). Once separated, each part plays in its own player here.
import {
	type Asset,
	referenceStems,
	STEM_LABELS,
	STEMS,
} from "@fishcut/core/document";
import { useState } from "react";
import { daemon, jobProgressText, runJob } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { LoaderIcon } from "@/shared/ui";
import { ModelField, useTaskModels } from "@/shared/ui/ModelField.tsx";

export interface ReferenceStemsProps {
	projectId: string;
	asset: Asset;
}

interface State {
	busy: boolean;
	message: string;
	error: string | null;
}

const IDLE: State = { busy: false, message: "", error: null };

export function ReferenceStems({ projectId, asset }: ReferenceStemsProps) {
	const task = useTaskModels("reference_separation");
	const [state, setState] = useState<State>(IDLE);
	const stems = referenceStems(asset);
	const noSound = asset.props.has_audio === false;

	// another reference starts with no job state (reset while rendering, React's pattern for state that follows a prop)
	const [shownId, setShownId] = useState(asset.id);
	if (shownId !== asset.id) {
		setShownId(asset.id);
		setState(IDLE);
	}

	const separate = async () => {
		setState({ busy: true, message: "시작", error: null });
		try {
			const job = await runJob(
				projectId,
				"reference.separate",
				{
					reference_id: asset.id,
					...(task.model ? { model: task.model } : {}),
				},
				(j) =>
					setState({
						busy: true,
						message: jobProgressText(j),
						error: null,
					}),
			);
			const r = job.result as { candidates?: number } | null;
			setState({
				busy: false,
				message: `효과음 후보 ${r?.candidates ?? 0}개`,
				error: null,
			});
		} catch (e) {
			setState({ busy: false, message: "", error: errorMessage(e) });
		}
	};

	return (
		<div
			className="reference-analysis reference-stems"
			data-testid="reference-stems"
		>
			<ModelField
				task={task}
				label="소리 분리 모델"
				data-testid="reference-separate-model"
			/>
			<button
				type="button"
				data-testid="reference-separate"
				disabled={state.busy || noSound}
				title={noSound ? "이 레퍼런스에는 소리가 없습니다" : undefined}
				onClick={() => void separate()}
			>
				{state.busy ? (
					<>
						<LoaderIcon spinning inline size={12} /> 소리 분리 중
					</>
				) : stems ? (
					"다시 소리 분리"
				) : (
					"소리 분리"
				)}
			</button>
			<small
				className={state.error ? "reference-error" : "dim"}
				data-testid="reference-separate-status"
				role="status"
			>
				{state.error ?? state.message}
			</small>
			{stems ? (
				<>
					{STEMS.map((stem) => (
						<div
							key={`${asset.id}-${stems[stem]}`}
							className="reference-stem"
							data-testid={`reference-stem-${stem}`}
						>
							<span className="reference-stem-label">{STEM_LABELS[stem]}</span>
							{/* biome-ignore lint/a11y/useMediaCaption: one part of a reference's sound kept for analysis; its 전사 is in the notes */}
							<audio
								data-testid={`reference-stem-audio-${stem}`}
								data-path={stems[stem]}
								src={daemon.stemUrl(projectId, asset.id, stem)}
								controls
								preload="metadata"
							/>
						</div>
					))}
					<small className="dim" data-testid="reference-separated-with">
						{stems.separated_with}
					</small>
				</>
			) : null}
		</div>
	);
}
