// The one 모델 없음 줄 (glossary UI 부품, #1666): a local model whose files are not on this machine shows its name, "모델 없음"
// and 모델 받기, as the 키 없음 줄 does for a key. It stands where the work that needs the model is started, not in the
// settings, so a person who has none yet sees what to do first.
import type { ModelSummary } from "@/shared/api";
import { MissingRow } from "./KeyMissingRow.tsx";
import { ModelDownloadButton } from "./ModelDownloadButton.tsx";

export function ModelMissingRow({
	model,
	onComplete,
}: {
	model: Pick<ModelSummary, "id" | "label" | "provider">;
	/** The files are here: read the model list again. */
	onComplete(): void;
}) {
	return (
		<MissingRow
			name={model.label}
			lacks="모델 없음"
			testId={`model-missing-${model.id}`}
		>
			<ModelDownloadButton
				provider={model.provider ?? ""}
				model={model.id}
				onComplete={onComplete}
			/>
		</MissingRow>
	);
}
