import type { ModelSummary } from "@fishcut/core/providers";
import { useState } from "react";
import type { VideoChannel } from "@/shared/api";
import { Button } from "@/shared/ui";
import { languageName, presetById, speed } from "../lib/voice-names.ts";
import type { VoicePresetsState } from "../model/use-voice-presets.ts";
import s from "./ChannelVoiceLine.module.css";
import { DefaultVoiceDialog } from "./DefaultVoiceDialog.tsx";
import { PresetSampleButton } from "./PresetSampleButton.tsx";

/** A channel's 기본 목소리 (glossary, #2290) in its settings: whose voice it is, how it sounds, and the window that changes it. */
export function ChannelVoiceLine({
	channel,
	channels,
	presets: { presets, error },
	models,
	onChanged,
}: {
	channel: VideoChannel;
	/** Every connected channel, this one too. */
	channels: readonly VideoChannel[];
	presets: VoicePresetsState;
	models: readonly ModelSummary[] | null;
	onChanged(): void;
}) {
	const [open, setOpen] = useState(false);
	const preset = presetById(presets, channel.voice_preset);
	const id = `channel-voice-${channel.id}`;
	return (
		<div className={s.line} data-testid={id}>
			<p className={s.what}>
				<span>기본 목소리</span>{" "}
				{!channel.voice_preset ? (
					<span>정하지 않음</span>
				) : preset ? (
					<>
						<strong>{preset.label}</strong>{" "}
						<span>
							{languageName(preset.language)}, {speed(preset.rate)}
						</span>
					</>
				) : presets ? (
					<span className="warn">
						정해 둔 목소리가 이 컴퓨터에 없습니다. 다시 고르세요
					</span>
				) : (
					<span>{error ?? "읽는 중"}</span>
				)}
			</p>
			{preset ? <PresetSampleButton preset={preset} models={models} /> : null}
			<Button
				aria-label={`${channel.name}의 기본 목소리 ${channel.voice_preset ? "바꾸기" : "정하기"}`}
				data-testid={`${id}-change`}
				onClick={() => setOpen(true)}
			>
				{channel.voice_preset ? "바꾸기" : "정하기"}
			</Button>
			{open ? (
				<DefaultVoiceDialog
					channel={channel}
					channels={channels}
					presets={presets}
					models={models}
					onChanged={onChanged}
					onClose={() => setOpen(false)}
				/>
			) : null}
		</div>
	);
}
