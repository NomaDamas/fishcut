import type { VoiceRecord } from "@fishcut/core/providers/voice-record";
import { useState } from "react";
import {
	presetById,
	useVoicePresets,
	voiceName,
} from "@/features/channel-voice";
import { type ModelSummary, useLoadModels } from "@/shared/api";

/** The narration of the video that is published. */
export interface PublishNarration {
	language: string;
	/** The voice it was read with; undefined before there is one. */
	voice: VoiceRecord | undefined;
	rate: number | undefined;
}

/** Whose voice the video has, where its channel is picked: another channel does not read it again (#2290). */
export function NarrationLine({
	narration: { language, voice, rate },
	channelVoice,
}: {
	narration: PublishNarration;
	/** The 기본 목소리 of the channel on the screen. */
	channelVoice: string | null | undefined;
}) {
	const { presets } = useVoicePresets();
	const [models, setModels] = useState<ModelSummary[] | null>(null);
	useLoadModels("text_to_speech", setModels);
	const name = voice && voiceName(presets, models, language, voice, rate);
	const wanted = presetById(presets, channelVoice);
	return (
		<>
			<div className="publish-field" data-testid="publish-narration">
				<span>나레이션</span>
				<span>{name ?? "만들기 전"}</span>
			</div>
			{name && wanted?.language === language && wanted.label !== name ? (
				<small className="dim" data-testid="publish-narration-stays">
					채널을 바꿔도 만들어 둔 나레이션은 바뀌지 않습니다.
				</small>
			) : null}
		</>
	);
}
