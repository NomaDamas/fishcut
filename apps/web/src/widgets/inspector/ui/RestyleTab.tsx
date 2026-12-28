// The AI 화풍 tab (#1160): the daemon's `video_restyle` models (GET /api/models). No provider of the capability ships,
// so the tab shows that state as it is and its controls stay off; with a registered model it starts the
// `video.restyle` job, which points the segment at the redrawn file as one history entry.
import type { Segment } from "@fishcut/core/document";
import { useState } from "react";
import { type ModelSummary, runJob, useLoadModels } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { Button, ModelOptions } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";

const CAPABILITY = "video_restyle";

export function RestyleTab({
	projectId,
	segment,
}: {
	projectId?: string;
	segment: Segment;
}) {
	const [models, setModels] = useState<ModelSummary[] | null>(null);
	const [model, setModel] = useState("");
	const [prompt, setPrompt] = useState("");
	const [state, setState] = useState("");
	const [busy, setBusy] = useState(false);
	useLoadModels(CAPABILITY, setModels);
	const none = models !== null && models.length === 0;
	const ready = !!projectId && !!models?.length && prompt.trim() !== "";
	const start = async () => {
		if (!projectId || !ready) return;
		setBusy(true);
		setState("시작");
		try {
			await runJob(
				projectId,
				"video.restyle",
				{
					segment_id: segment.id,
					prompt: prompt.trim(),
					...(model ? { model } : {}),
				},
				(j) => setState(`${Math.round(j.progress * 100)}%`),
			);
			setState("완료");
		} catch (e) {
			setState(errorMessage(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<div
			className={`insp-restyle${none ? " is-off" : ""}`}
			data-testid="inspector-restyle"
			data-state={models === null ? "loading" : none ? "no_provider" : "ready"}
		>
			{none ? (
				<p className="insp-restyle-none" data-testid="restyle-no-provider">
					연결된 AI 화풍 공급자가 없습니다
				</p>
			) : null}
			<dl className="insp-group">
				{models && models.length > 1 ? (
					<div className="insp-row insp-preset">
						<dt>
							<label htmlFor="fld-restyle-model">모델</label>
						</dt>
						<dd className="insp-edit-cell">
							<Select
								id="fld-restyle-model"
								className="insp-input"
								value={model}
								onPick={setModel}
							>
								<ModelOptions models={models} />
							</Select>
						</dd>
					</div>
				) : null}
				<div className="insp-row insp-text">
					<dt>
						<label htmlFor="fld-restyle-prompt">화풍</label>
					</dt>
					<dd className="insp-edit-cell">
						<textarea
							id="fld-restyle-prompt"
							className="insp-textarea"
							data-testid="restyle-prompt"
							rows={2}
							value={prompt}
							disabled={none || busy}
							onChange={(e) => setPrompt(e.target.value)}
						/>
					</dd>
				</div>
			</dl>
			<Button
				className="insp-restyle-start"
				data-testid="restyle-start"
				disabled={!ready || busy}
				onClick={() => void start()}
			>
				다시 그리기
			</Button>
			{state ? (
				<small className="dim" data-testid="restyle-state">
					{state}
				</small>
			) : null}
		</div>
	);
}
