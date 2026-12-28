// Narration settings as lists filled from the daemon's model catalog (`GET /api/models`, the data is
// packages/core/providers/models.json plus any provider module the daemon loaded). They show the voice that reads now,
// whoever picked it; a model or a voice picked here is this video's own (#2290).

import type { ProviderDiscovery } from "@fishcut/core/providers";
import type { VoiceRecord } from "@fishcut/core/providers/voice-record";
import { useEffect, useRef, useState } from "react";
import {
	isMine,
	presetById,
	presetOf,
	type VoicePresets,
	type VoicePresetsState,
} from "@/features/channel-voice";
import {
	daemon,
	type ModelSummary,
	type NarrationVoiceAnswer,
	type VoicePresetRow,
} from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { useSettingsSection } from "@/shared/lib/settings-nav.ts";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, KeyMissingList, KeyMissingRow, LoaderIcon } from "@/shared/ui";
import { TaskProviderModels } from "@/shared/ui/ProviderBrowser.tsx";
import { Select } from "@/shared/ui/Select.tsx";
import { compatibleVoices, VoiceSelect } from "@/shared/ui/VoiceSelect.tsx";
import type { VoiceOptions } from "../lib/short.ts";
import { VoiceCloneDialog } from "./VoiceCloneDialog.tsx";

export interface VoiceChoice {
	model: string;
	voice: string;
	alignModel: string;
	/** The 목소리 프리셋 (shared or mine) it is; absent or "" when it is none. */
	preset?: string;
}

const TTS = "text_to_speech";
const ALIGN = "alignment";

export function forLanguage(
	models: readonly ModelSummary[],
	cap: string,
	lang: string,
) {
	return models.filter(
		(m) =>
			m.capability === cap &&
			m.languages.includes(lang) &&
			m.discovery_latest !== false,
	);
}

const pickable = (m: ModelSummary) =>
	m.state !== "key_missing" && m.state !== "unsupported";

/**
 * A model in a list: an API model says so (paid) and why it cannot be picked (no key; its name is never shown). A local
 * model that is not here can be picked: the 모델 없음 줄 above the narration then fetches it.
 */
export function modelLabel(m: ModelSummary): string {
	if (m.state === "unsupported") return `${m.label} (지원 안 함)`;
	if (m.state === "key_missing") return `${m.label} [API, 유료] - 키 없음`;
	if (m.state === "missing") return `${m.label} - 모델 없음`;
	return m.runs === "api" ? `${m.label} [API, 유료]` : m.label;
}

const defaultOf = (
	models: readonly ModelSummary[],
	cap: string,
	lang: string,
) => forLanguage(models, cap, lang).find((m) => m.default_for.includes(lang));

/** The model a choice names, else the language's default one: the one whose voices the lists show. */
export function chosenModel(
	models: readonly ModelSummary[],
	lang: string,
	c: VoiceChoice,
): ModelSummary | undefined {
	return c.model
		? models.find((m) => m.id === c.model)
		: defaultOf(models, TTS, lang);
}

/**
 * The choice that reads as a made narration did: the preset with that voice and speed, else its model and voice, named
 * even when they are the default ones. Undefined for a voice the lists cannot show: a model that is gone or has no key,
 * a voice its model does not speak with by itself (a designed one) and that no preset holds.
 */
export function choiceOfRecord(
	models: readonly ModelSummary[],
	presets: VoicePresets | null,
	lang: string,
	r: VoiceRecord,
	rate?: number,
): VoiceChoice | undefined {
	const model = forLanguage(models, TTS, lang).find((m) => m.id === r.model);
	if (!model || !pickable(model)) return undefined;
	const preset = presetOf(presets, lang, r, rate);
	if (preset && (rate === undefined || preset.rate === rate))
		return choiceOfPreset(preset);
	if (!r.voice.name || r.voice.mode !== (model.voice_mode ?? "preset"))
		return undefined;
	return { model: model.id, voice: r.voice.name, alignModel: "" };
}

export const choiceOfPreset = (p: VoicePresetRow): VoiceChoice => ({
	model: p.model,
	voice: p.voice ?? "",
	alignModel: "",
	preset: p.id,
});

/** The voice a choice names, else the first one its model offers in the language. */
export const voiceOf = (
	model: ModelSummary | undefined,
	lang: string,
	c: VoiceChoice,
): string =>
	c.voice ||
	model?.default_voice[lang] ||
	compatibleVoices(model?.voices ?? [], lang)[0]?.id ||
	"";

/**
 * A choice as the job takes it. One without a model names no voice, so the daemon's rule gives one. One with a model
 * names the voice as well: without it the style's own would read with that model.
 */
export function voiceOptions(
	models: readonly ModelSummary[],
	lang: string,
	c: VoiceChoice,
): VoiceOptions {
	const voice = c.model && voiceOf(chosenModel(models, lang, c), lang, c);
	return {
		...(c.preset ? { preset: c.preset } : {}),
		...(c.model ? { model: c.model } : {}),
		...(voice ? { voice } : {}),
		...(c.alignModel ? { alignModel: c.alignModel } : {}),
	};
}

/** One line for the folded settings: the model and voice that will be used. */
export function voiceSummary(
	models: readonly ModelSummary[],
	lang: string,
	c: VoiceChoice,
): string {
	const model = chosenModel(models, lang, c);
	return [model?.label ?? "기본", voiceOf(model, lang, c)]
		.filter(Boolean)
		.join(", ");
}

export function VoiceSettings({
	models,
	error,
	language,
	value,
	rule,
	presets: { presets, error: presetListError, read: readPresets },
	onChange,
	onReady,
	onTrouble,
}: {
	models: readonly ModelSummary[] | null;
	error: string | null;
	language: string;
	/** The voice that reads; without a model while nobody is known to. */
	value: VoiceChoice;
	/** The daemon's rule gave that voice, and answers for it; absent for one picked for this video. */
	rule?: NarrationVoiceAnswer | undefined;
	presets: VoicePresetsState;
	/** The pick of this video: its model is always named. */
	onChange(next: VoiceChoice): void;
	onReady?(ready: boolean): void;
	/** Why the voice cannot read now (its tool is not installed, its list did not come), null when nothing is wrong. */
	onTrouble?(why: string | null): void;
}) {
	const [discovered, setDiscovered] = useState<ModelSummary[]>([]);
	const list = [
		...(models ?? []),
		...discovered.filter((m) => !models?.some((x) => x.id === m.id)),
	];
	const found = (m: ModelSummary) =>
		setDiscovered((old) => [...old.filter((x) => x.id !== m.id), m]);
	const tts = forLanguage(list, TTS, language);
	const ttsDefault = defaultOf(list, TTS, language);
	const alignDefault = defaultOf(list, ALIGN, language);
	const model = chosenModel(list, language, value);
	const cloneModel = tts.find(
		(m) => m.voice_mode === "clone" && m.runs === "local",
	);
	const cloneProvider = cloneModel?.provider;
	const [metadata, setMetadata] = useState<ProviderDiscovery | null>(null);
	const [loading, setLoading] = useState(false);
	const settingsSection = useSettingsSection();
	const [retry, setRetry] = useState(0);
	const lastRetry = useRef(0);
	const focusRevision = useFocusRevision();
	// the cloud providers of these models that have no key: one 키 없음 줄 each under the model list (#1735). Read
	// again when the window gets the focus back or the settings close, so a key put in meanwhile takes its line away.
	const [providers, setProviders] = useState<ProviderDiscovery[]>([]);
	useEffect(() => {
		if (settingsSection) return;
		void focusRevision;
		return whileLive(daemon.providers(), setProviders, () => {});
	}, [settingsSection, focusRevision]);
	const keyless = providers.filter(
		(p) =>
			p.runs === "api" &&
			p.connection === "key_missing" &&
			(model?.provider === p.id ||
				tts.some((m) => m.provider === p.id && m.state === "key_missing")),
	);
	const [voiceError, setVoiceError] = useState<string | null>(null);
	const [cloneOpen, setCloneOpen] = useState(false);
	const [cloneMetadata, setCloneMetadata] = useState<ProviderDiscovery | null>(
		null,
	);
	const [presetError, setPresetError] = useState<string | null>(null);
	const pickedPreset = presetById(presets, value.preset);
	useEffect(() => {
		setMetadata(null);
		setVoiceError(null);
		if (!model?.provider || settingsSection) return;
		// a model's files came: its provider answers for them now
		void [focusRevision, model.state];
		const force = lastRetry.current !== retry;
		lastRetry.current = retry;
		setLoading(true);
		return whileLive(
			force
				? daemon.refreshProvider(model.provider)
				: daemon.ensureProvider(model.provider),
			(row) => {
				setMetadata(row);
				setLoading(false);
			},
			(e) => {
				setVoiceError(errorMessage(e));
				setLoading(false);
			},
		);
	}, [model?.provider, model?.state, retry, settingsSection, focusRevision]);
	const metadataModel =
		metadata?.models.find(
			(m) =>
				m.id === model?.id ||
				(model?.provider_model_id &&
					m.provider_model_id === model.provider_model_id),
		) ??
		metadata?.models.find(
			(m) => m.capability === TTS && m.label === model?.label,
		);
	useEffect(() => {
		if (!cloneOpen || !cloneProvider) return;
		return whileLive(
			daemon.ensureProvider(cloneProvider),
			setCloneMetadata,
			() => setCloneMetadata(null),
		);
	}, [cloneOpen, cloneProvider]);
	const voices =
		metadataModel?.options.find((o) => o.id === "voice")?.values ??
		model?.voices ??
		[];
	const blocked =
		loading ||
		!!voiceError ||
		!!metadata?.error ||
		metadata?.connection === "key_missing" ||
		metadata?.connection === "rejected";
	// a voice preset names its voice itself, and the list may not hold it (a registered clone, a designed voice): the
	// daemon checks it when the narration starts
	const named = !!rule || !!value.preset;
	useEffect(() => {
		if (
			!named &&
			!blocked &&
			metadata?.complete &&
			!metadata.stale &&
			value.voice &&
			!compatibleVoices(voices, language).some((v) => v.id === value.voice)
		)
			onChange({ ...value, voice: "" });
	}, [named, blocked, metadata, value, voices, language, onChange]);
	const shownVoice = voiceOf(model, language, value);
	const ready =
		!!model &&
		!blocked &&
		(named ||
			model.voice_mode === "design" ||
			compatibleVoices(voices, language).some((v) => v.id === shownVoice));
	useEffect(() => {
		onReady?.(ready);
	}, [ready, onReady]);
	const trouble =
		voiceError ??
		(metadata?.error && metadata.connection !== "key_missing"
			? errorMessage(metadata.error)
			: null);
	useEffect(() => {
		if (!loading) onTrouble?.(trouble);
	}, [loading, trouble, onTrouble]);

	/** Changes 내 목소리 프리셋; `change` answers the preset a voice picked for this video goes on with. */
	const changeMine = async (change: () => Promise<string>) => {
		try {
			const preset = await change();
			await readPresets();
			setPresetError(null);
			if (!rule) onChange({ ...value, preset });
		} catch (e) {
			setPresetError(errorMessage(e));
		}
	};
	/** The voice that reads as a 내 목소리 프리셋, with the speed and the instruction it reads with when they are known. */
	const saveMine = async () => {
		if (!model || !shownVoice) return;
		const same = rule
			? { ...rule.voice, voice_mode: rule.voice.mode, rate: rule.rate }
			: pickedPreset;
		await changeMine(async () => {
			const saved = await daemon.saveVoicePreset({
				label: `${model.label}, ${shownVoice}`.slice(0, 40),
				language,
				model: model.id,
				voice: shownVoice,
				...(same?.voice_mode ? { voice_mode: same.voice_mode } : {}),
				...(same ? { rate: same.rate } : {}),
				...(same?.instruct ? { instruct: same.instruct } : {}),
			});
			return saved.id;
		});
	};
	const removeMine = (preset: string) =>
		changeMine(async () => {
			await daemon.removeVoicePreset(preset);
			return "";
		});

	return (
		<details className="step-more" data-testid="voice-settings">
			<summary>
				음성 설정{" "}
				{value.model ? (
					<span className="dim">{voiceSummary(list, language, value)}</span>
				) : null}
			</summary>
			{error ? (
				<p className="warn step-hint" data-testid="models-error">
					모델 목록을 읽지 못했습니다: {error}
				</p>
			) : null}
			<div className="step-field">
				<span>목소리 프리셋</span>
				<Button
					data-testid="voice-preset-save"
					disabled={!ready || !shownVoice}
					onClick={() => void saveMine()}
				>
					내 목소리 프리셋으로 저장
				</Button>
				{!rule && value.preset && isMine(value.preset) ? (
					<Button
						data-testid="voice-preset-remove"
						onClick={() => void removeMine(value.preset ?? "")}
					>
						내 목소리 프리셋 지우기
					</Button>
				) : null}
				{presetError ? <span role="alert">{presetError}</span> : null}
				{presetListError ? (
					<span role="status">프리셋 목록을 읽지 못했습니다</span>
				) : null}
			</div>
			<Select
				labelClass="step-field"
				label={<span>음성 모델</span>}
				data-testid="tts-model"
				value={value.model === ttsDefault?.id ? "" : value.model}
				disabled={models === null}
				onPick={(model) =>
					onChange({
						...value,
						model: model || (ttsDefault?.id ?? ""),
						voice: "",
						preset: "",
					})
				}
			>
				<option value="">
					{ttsDefault ? `기본: ${ttsDefault.label}` : "기본"}
				</option>
				{tts
					.filter((m) => m !== ttsDefault)
					.map((m) => (
						<option key={m.id} value={m.id} disabled={!pickable(m)}>
							{modelLabel(m)}
						</option>
					))}
			</Select>
			{keyless.length > 0 ? (
				<div className="step-field" data-testid="voice-key-missing">
					<span />
					<KeyMissingList>
						{keyless.map((p) => (
							<KeyMissingRow
								key={p.id}
								name={p.label}
								keyName={p.key_name}
								testId={`voice-key-missing-${p.id}`}
							/>
						))}
					</KeyMissingList>
				</div>
			) : null}
			<div className="step-field">
				<span>목소리</span>
				<VoiceSelect
					voices={voices}
					language={language}
					value={shownVoice}
					onChange={(voice) =>
						onChange({
							...value,
							model: model?.id ?? value.model,
							voice,
							preset: "",
						})
					}
					disabled={blocked}
					testId="tts-voice"
					{...(model?.provider ? { previewProvider: model.provider } : {})}
				/>
				{cloneProvider ? (
					<Button
						data-testid="voice-clone-open"
						onClick={() => {
							setCloneMetadata(null);
							setCloneOpen(true);
						}}
					>
						내 목소리 등록
					</Button>
				) : null}
				{loading ? (
					<span role="status">
						<LoaderIcon spinning inline size={12} /> 목소리 불러오는 중
					</span>
				) : null}
				{voiceError ? <span role="alert">{voiceError}</span> : null}
				{metadata?.stale ? <span role="status">이전 목소리 목록</span> : null}
				{metadata && !metadata.complete ? (
					<span role="status">목소리 목록 일부만 확인됨</span>
				) : null}
				{metadata?.error && metadata.connection !== "key_missing" ? (
					<span role="status">
						목소리 목록을 확인하지 못했습니다. {errorMessage(metadata.error)}
					</span>
				) : null}
				{!loading &&
				voices.length === 0 &&
				metadata?.connection !== "key_missing" ? (
					<span role="status">목소리 목록 없음</span>
				) : null}
				{model?.provider && !loading ? (
					<Button onClick={() => setRetry((v) => v + 1)}>목록 다시 확인</Button>
				) : null}
			</div>
			<Select
				labelClass="step-field"
				label={<span>단어 시각 모델</span>}
				data-testid="align-model"
				value={value.alignModel}
				disabled={models === null}
				onPick={(alignModel) => onChange({ ...value, alignModel })}
				options={[
					["", alignDefault ? `기본: ${alignDefault.label}` : "기본"],
					...forLanguage(list, ALIGN, language)
						.filter((m) => m !== alignDefault)
						.map((m) => [m.id, m.label] as const),
				]}
			/>
			<TaskProviderModels
				title="음성 모델 찾아보기"
				capability={TTS}
				onSelect={(m, voice) => {
					found(m);
					onChange({ ...value, model: m.id, voice: voice ?? "", preset: "" });
				}}
			/>
			<TaskProviderModels
				title="단어 시각 모델 찾아보기"
				capability={ALIGN}
				onSelect={(m) => {
					found(m);
					onChange({ ...value, alignModel: m.id });
				}}
			/>
			{cloneOpen && cloneProvider && cloneModel ? (
				<VoiceCloneDialog
					language={language}
					provider={cloneProvider}
					model={cloneModel.id}
					modelReady={
						cloneMetadata?.models.find((m) => m.id === cloneModel.id)
							?.availability === "installed"
					}
					onModelReady={() => {
						void daemon.ensureProvider(cloneProvider).then(setCloneMetadata);
					}}
					onClose={() => setCloneOpen(false)}
					onRegistered={(voice) => {
						onChange({ ...value, model: cloneModel.id, voice, preset: "" });
						setCloneOpen(false);
						setRetry((v) => v + 1);
					}}
				/>
			) : null}
		</details>
	);
}
