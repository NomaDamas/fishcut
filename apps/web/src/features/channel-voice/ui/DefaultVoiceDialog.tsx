// The window that picks a channel's 기본 목소리 (glossary, #2290), opened from the settings' channel and from the 나레이션
// step. It is a voice preset of this computer; other channels can take the same one in one go. Saved to each channel's
// own settings (채널 기본값): a narration that is already made stays as it is.
import type { ModelSummary } from "@fishcut/core/providers";
import { useId, useState } from "react";
import { daemon, type VideoChannel, type VoicePresetRow } from "@/shared/api";
import { useWork } from "@/shared/lib/use-work.ts";
import { Button, Dialog, Radio, RadioGroup, ServiceTile } from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import {
	languageName,
	presetById,
	speed,
	type VoicePresets,
} from "../lib/voice-names.ts";
import s from "./DefaultVoiceDialog.module.css";
import { PresetSampleButton } from "./PresetSampleButton.tsx";

export function DefaultVoiceDialog({
	channel,
	channels,
	presets,
	models,
	onChanged,
	onClose,
}: {
	channel: VideoChannel;
	/** Every channel, this one too. */
	channels: readonly VideoChannel[];
	presets: VoicePresets | null;
	models: readonly ModelSummary[] | null;
	/** A channel's voice was saved. */
	onChanged(): void;
	onClose(): void;
}) {
	const id = useId();
	const now = presetById(presets, channel.voice_preset);
	const [chosen, setChosen] = useState<string>();
	// what the channel has until the person chooses; undefined while its voice is not known (the presets are on their way) or
	// is gone, so that saving another thing here never takes it away
	const picked = chosen ?? (channel.voice_preset ? now?.id : "");
	const [also, setAlso] = useState<readonly string[]>([]);
	const { busy, error, run } = useWork();
	const others = channels.filter((c) => c.id !== channel.id);
	const isPaid = (p: VoicePresetRow | undefined) =>
		models?.find((m) => m.id === p?.model)?.runs === "api";
	const save = () =>
		run(async () => {
			try {
				for (const c of [channel.id, ...also])
					await daemon.setChannelVoice(c, picked || null);
			} finally {
				// one that failed leaves the ones before it saved
				onChanged();
			}
			onClose();
		});
	const choice = (value: string, name: string, note: string, paid = false) => (
		<label className={s.choice}>
			<Radio
				value={value}
				data-testid={`default-voice-${value || "none"}`}
				{...(value === picked ? { "data-autofocus": true } : {})}
			/>
			<span className={s.words}>
				<span>
					<strong>{name}</strong>
					{paid ? <span className={s.paid}>유료</span> : null}
				</span>
				<small>{note}</small>
			</span>
		</label>
	);
	return (
		<Dialog
			labelledBy={id}
			className="settings-dialog"
			onClose={onClose}
			data-testid="default-voice-dialog"
		>
			<div className={s.panel}>
				<h2 id={id}>{channel.name}의 기본 목소리</h2>
				{channel.voice_preset && presets && !now ? (
					<p className={`${s.note} warn`} role="status">
						정해 둔 목소리 프리셋({channel.voice_preset})이 이 컴퓨터에
						없습니다. 다시 고르세요.
					</p>
				) : null}
				<RadioGroup
					className={s.voices}
					aria-labelledby={id}
					value={picked ?? null}
					onValueChange={(value) => setChosen(value ?? undefined)}
				>
					{choice("", "정하지 않음", "템플릿의 목소리로 읽습니다")}
					{(
						[
							["내 목소리 프리셋", presets?.mine],
							["공용", presets?.shared],
						] as const
					).map(([title, rows]) =>
						rows?.length ? (
							<div key={title} className={s.group}>
								<h3>{title}</h3>
								{rows.map((p) => (
									<div key={p.id} className={s.row}>
										{choice(
											p.id,
											p.label,
											`${languageName(p.language)}, ${speed(p.rate)}`,
											isPaid(p),
										)}
										<PresetSampleButton preset={p} models={models} />
									</div>
								))}
							</div>
						) : null,
					)}
				</RadioGroup>
				{isPaid(presetById(presets, picked)) ? (
					<p className={`${s.note} warn`} role="status">
						유료 목소리입니다. 기본으로 정해도 만들기 전에 매번 확인을 받습니다.
					</p>
				) : null}
				{others.length > 0 ? (
					<fieldset className={s.group}>
						<legend>함께 바꿀 채널</legend>
						{others.map((c) => (
							<Check
								key={c.id}
								className={s.choice}
								data-testid={`default-voice-also-${c.id}`}
								checked={also.includes(c.id)}
								onCheck={(on) =>
									setAlso((old) =>
										on ? [...old, c.id] : old.filter((x) => x !== c.id),
									)
								}
							>
								<ServiceTile platform={c.platform} small named />
								<span className={s.words}>{c.name}</span>
							</Check>
						))}
					</fieldset>
				) : null}
				{error ? (
					<p className="warn" role="alert">
						{error}
					</p>
				) : null}
				<div className={s.footer}>
					<Button onClick={onClose}>취소</Button>
					<Button
						variant="primary"
						disabled={busy || !presets || picked === undefined}
						onClick={() => void save()}
						data-testid="default-voice-save"
					>
						저장
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
