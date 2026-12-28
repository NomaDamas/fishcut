// What the 나레이션 step says about the voice that reads (#2290). Which one that is the daemon decides
// (`GET .../speech/voice`, glossary 목소리를 고르는 순서); the step only lays a voice picked for this video over its answer.
import {
	isMine,
	languageName,
	presetById,
	presetList,
	speed,
	type VoicePresets,
	voiceName,
} from "@/features/channel-voice";
import type {
	ModelSummary,
	NarrationVoiceAnswer,
	VideoChannel,
} from "@/shared/api";

/** Who reads when no channel's voice does. */
const without = (rule: NarrationVoiceAnswer | null): string =>
	rule?.voice_from === "model" ? "기본 모델의 목소리" : "템플릿의 목소리";

/** Why the rule's voice reads, and what keeps the channel's from it. `connected`: there are channels to pick from. */
export function ruleWords(
	rule: NarrationVoiceAnswer,
	channel: VideoChannel | undefined,
	presets: VoicePresets | null,
	connected: boolean,
): string {
	if (!channel)
		return connected
			? `올릴 채널을 정하지 않아 ${without(rule)}로 읽습니다.`
			: `${without(rule)}입니다.`;
	if (rule.voice_from === "channel")
		return `${channel.name}의 기본 목소리입니다.`;
	if (rule.channel?.unused === "language") {
		const speaks = presetById(presets, channel.voice_preset)?.language;
		return `${channel.name}의 기본 목소리는 ${speaks ? languageName(speaks) : "다른 언어"}라서 ${languageName(rule.language)} 대본을 읽지 못합니다. ${without(rule)}로 읽습니다.`;
	}
	return `${channel.name}에 정해 둔 목소리가 없어 ${without(rule)}로 읽습니다.`;
}

export const ruleVoiceName = (
	rule: NarrationVoiceAnswer,
	presets: VoicePresets | null,
	models: readonly ModelSummary[] | null,
): string =>
	rule.preset?.label ??
	voiceName(presets, models, rule.language, rule, rule.rate);

/** A voice's name in a sentence. */
const spoken = (name: string): string =>
	name.endsWith("목소리") ? name : `${name} 목소리`;

/** The narration that is there, by the voices' names. `next`: the one that would read a new one, when it is known. */
export const madeWords = (made: string, next: string | undefined): string =>
	next === undefined || next === made
		? `${spoken(made)}로 만든 나레이션이 들어 있습니다.`
		: `만들어 둔 나레이션은 ${spoken(made)}입니다. 그대로 두거나 ${spoken(next)}로 다시 만들 수 있습니다.`;

/** What a model lacks to read now, in one word. */
export const modelLacks = (
	model: ModelSummary | undefined,
): string | undefined =>
	model?.state === "key_missing"
		? "키 없음"
		: model?.state === "missing"
			? "모델 없음"
			: model?.state === "unsupported"
				? "지원 안 함"
				: undefined;

/** The first line of the list: no voice of its own, the rule's reads. */
export const BY_RULE = "";
/** A voice from 음성 설정 that is no voice preset. */
export const FROM_SETTINGS = "@settings";

export interface VoiceLine {
	value: string;
	name: string;
	note?: string | undefined;
	badge?: string | undefined;
	above?: string;
}

/** The voices a person can pick for the narration: the rule's, then those for this video only. */
export function voiceChoices({
	rule,
	channel,
	settings,
	presets,
	models,
	language,
}: {
	rule: NarrationVoiceAnswer | null;
	channel: VideoChannel | undefined;
	/** The name of the voice picked in 음성 설정, when that is the one that reads and it is no preset. */
	settings: string | undefined;
	presets: VoicePresets | null;
	models: readonly ModelSummary[] | null;
	language: string;
}): VoiceLine[] {
	const ofChannel = rule
		? rule.voice_from === "channel"
		: !!channel?.voice_preset;
	const forThis: VoiceLine[] = [
		...(settings === undefined
			? []
			: [
					{
						value: FROM_SETTINGS,
						name: settings,
						note: "음성 설정에서 고른 목소리",
					},
				]),
		...presetList(presets, language).map((p) => {
			const model = models?.find((m) => m.id === p.model);
			return {
				value: p.id,
				name: p.label,
				note: [
					isMine(p.id) ? "내 목소리 프리셋" : "공용",
					speed(p.rate),
					modelLacks(model),
				]
					.filter(Boolean)
					.join(", "),
				badge: model?.runs === "api" ? "유료" : undefined,
			};
		}),
	];
	return [
		{
			value: BY_RULE,
			name: ofChannel ? "채널의 기본" : without(rule),
			note:
				[
					ofChannel && channel?.name,
					rule && ruleVoiceName(rule, presets, models),
				]
					.filter(Boolean)
					.join(", ") || undefined,
			badge: rule?.paid ? "유료" : undefined,
		},
		...forThis.map((line, i) =>
			i === 0 ? { ...line, above: "이 영상에만" } : line,
		),
	];
}
