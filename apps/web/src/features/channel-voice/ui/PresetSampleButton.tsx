import type { ModelSummary } from "@fishcut/core/providers";
import { daemon, type VoicePresetRow } from "@/shared/api";
import { SampleButton } from "@/shared/ui/VoicePreviewButton.tsx";

/**
 * Hears a voice preset where no script is open: a local model's reads a fixed line (시험 듣기), a service's plays the
 * service's own free sample (미리듣기). A paid service is never asked to read for it.
 */
export function PresetSampleButton({
	preset,
	models,
}: {
	preset: VoicePresetRow;
	models: readonly ModelSummary[] | null;
}) {
	const model = models?.find((m) => m.id === preset.model);
	const service = model?.runs === "api" ? model.provider : undefined;
	return (
		<SampleButton
			url={
				service
					? daemon.voicePreviewUrl(service, preset.voice ?? "")
					: daemon.voicePresetSampleUrl(preset.id)
			}
			what={service ? "미리듣기" : "시험 듣기"}
			label={preset.label}
			testId={`preset-sample-${preset.id}`}
			disabled={model?.state === "key_missing" || model?.state === "missing"}
			title={
				model?.state === "key_missing"
					? "API 키를 연결하면 들을 수 있습니다"
					: model?.state === "missing"
						? "모델을 받으면 들을 수 있습니다"
						: undefined
			}
		/>
	);
}
