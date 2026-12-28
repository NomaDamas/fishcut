// 올릴 채널 and 목소리 of the narration to make (#2290): the channel the video goes to, whose voice reads and why, and a
// voice for this video only. What a channel reads with is set in its settings, or here in the same window.
import type { Json } from "@fishcut/core/kernel";
import { useState } from "react";
import {
	ChannelPicker,
	DefaultVoiceDialog,
	presetById,
	speed,
	type VideoChannelState,
	type VoicePresetsState,
} from "@/features/channel-voice";
import { daemon, type ModelSummary } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { Button, VoiceIcon } from "@/shared/ui";
import { OptionPicker } from "@/shared/ui/OptionPicker.tsx";
import {
	BY_RULE,
	FROM_SETTINGS,
	ruleWords,
	voiceChoices,
} from "../lib/narrator.ts";
import type { VoiceOptions } from "../lib/short.ts";
import s from "./NarrationVoice.module.css";
import { VoiceSample } from "./NarrationVoice.tsx";
import type { Narrator } from "./use-narrator.ts";

export function NarratorFields({
	projectId,
	narrator,
	channel,
	presets,
	models,
	language,
	api,
	paidOk,
	onPaidUsed,
	sampleParams,
	onSound,
}: {
	projectId: string;
	narrator: Narrator;
	channel: VideoChannelState;
	presets: VoicePresetsState;
	models: readonly ModelSummary[] | null;
	language: string;
	/** The voice that reads is an API one: a paid call. */
	api: boolean;
	paidOk: boolean;
	onPaidUsed(): void;
	sampleParams(
		o: VoiceOptions,
		confirmPaid: boolean,
	): { [key: string]: Json } | null;
	onSound?: (() => void) | undefined;
}) {
	const [setting, setSetting] = useState(false);
	const { busy, error, run } = useWork();
	const { own, rule, choice, name, sample } = narrator;
	const { shown } = channel;
	const channels = channel.channels ?? [];
	const preset = presetById(presets.presets, choice.preset);
	const why = own
		? "이 영상에만 쓰는 목소리입니다."
		: rule
			? ruleWords(rule, shown, presets.presets, channels.length > 0)
			: narrator.error
				? errorMessage(narrator.error)
				: "";
	// a voice of this video can become the channel's; a channel without one, or whose voice is gone, can get one here
	const canSave = own && preset && shown && shown.voice_preset !== preset.id;
	const canSet =
		!own && shown && (rule ? rule.channel?.unused === "unset" : narrator.error);
	const trouble = error ?? channel.error;
	const saveAsDefault = () =>
		run(async () => {
			if (!shown || !preset) return;
			await daemon.setChannelVoice(shown.id, preset.id);
			await channel.read();
			narrator.pick(BY_RULE);
		});
	return (
		<>
			{channels.length > 0 ? (
				<div className={s.field}>
					<span aria-hidden="true">올릴 채널</span>
					<ChannelPicker
						channels={channels}
						value={shown?.id}
						none
						noteOf={(c) =>
							c.voice_preset
								? (presetById(presets.presets, c.voice_preset)?.label ??
									"정해 둔 목소리가 이 컴퓨터에 없음")
								: "기본 목소리 없음"
						}
						busy={busy}
						testId="narration-channel"
						onPick={(id) => void run(() => channel.pick(id))}
					/>
				</div>
			) : null}
			<div className={s.field}>
				<span aria-hidden="true">목소리</span>
				<div className={s.pick}>
					<OptionPicker
						label="목소리"
						testId="narration-voice-pick"
						icon={<VoiceIcon />}
						value={own ? (preset?.id ?? FROM_SETTINGS) : BY_RULE}
						current={name ?? (narrator.error ? "정하지 못함" : "읽는 중")}
						currentNote={
							narrator.rate === undefined ? undefined : speed(narrator.rate)
						}
						valueData={(id) => ({ "data-voice-preset": id })}
						options={voiceChoices({
							rule: rule ?? null,
							channel: shown,
							settings: own && !preset ? name : undefined,
							presets: presets.presets,
							models,
							language,
						})}
						onChange={(id) => {
							if (id !== FROM_SETTINGS) narrator.pick(id);
						}}
					/>
					<VoiceSample
						projectId={projectId}
						options={sample ?? {}}
						params={(confirm) =>
							sample ? sampleParams(sample, confirm) : null
						}
						api={api}
						paidOk={paidOk}
						onPaidUsed={onPaidUsed}
						{...(onSound ? { onSound } : {})}
						label={name ?? "목소리"}
						testId="voice-sample"
					/>
				</div>
				<div className={s.why}>
					<p
						className={`step-hint ${narrator.error && !own ? "warn" : "dim"}`}
						role="status"
						data-testid="narration-voice-rule"
						data-from={own ? "video" : (rule?.voice_from ?? "")}
					>
						{why}
					</p>
					{canSave ? (
						<Button
							variant="ghost"
							disabled={busy}
							data-testid="narration-voice-save"
							onClick={() => void saveAsDefault()}
						>
							{shown.name}의 기본으로 저장
						</Button>
					) : canSet ? (
						<Button
							variant="ghost"
							data-testid="narration-voice-set"
							onClick={() => setSetting(true)}
						>
							기본 목소리 정하기
						</Button>
					) : null}
				</div>
				{trouble && trouble !== why ? (
					<p className="warn step-hint" role="alert">
						{trouble}
					</p>
				) : null}
			</div>
			{setting && shown ? (
				<DefaultVoiceDialog
					channel={shown}
					channels={channels}
					presets={presets.presets}
					models={models}
					onChanged={() => void channel.read()}
					onClose={() => setSetting(false)}
				/>
			) : null}
		</>
	);
}
