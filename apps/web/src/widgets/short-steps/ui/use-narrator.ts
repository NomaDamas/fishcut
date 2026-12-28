// The voice the next narration is read with (#2290): one picked for this video only, else what the daemon's rule gives
// for the channel on the screen. The rule itself is the daemon's; it is asked again when something it stands on changed.
import {
	type VoiceRecord,
	voiceKey,
} from "@fishcut/core/providers/voice-record";
import { useEffect, useRef, useState } from "react";
import {
	presetById,
	type VideoChannelState,
	type VoicePresetsState,
	voiceName,
} from "@/features/channel-voice";
import {
	daemon,
	type ModelSummary,
	type NarrationVoiceAnswer,
} from "@/shared/api";
import { useSettingsSection } from "@/shared/lib/settings-nav.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { ruleVoiceName } from "../lib/narrator.ts";
import type { NarrationVoices, VoiceOptions } from "../lib/short.ts";
import {
	choiceOfPreset,
	choiceOfRecord,
	chosenModel,
	type VoiceChoice,
	voiceOf,
	voiceOptions,
} from "./VoiceSettings.tsx";

const NO_PICK: VoiceChoice = { model: "", voice: "", alignModel: "" };

export interface Narrator {
	/** What the rule gives; undefined until the daemon answered, and when it gives none (`error`). */
	readonly rule: NarrationVoiceAnswer | undefined;
	readonly error: unknown;
	/** The voice is this video's own pick: the rule does not count. */
	readonly own: boolean;
	/** The voice that reads, as the settings list it. */
	readonly choice: VoiceChoice;
	/** Its name; undefined while nobody is known to read. */
	readonly name: string | undefined;
	/** Its speed when it is known, in syllables per second. */
	readonly rate: number | undefined;
	/** What a run sends: the pick's voice, or none, so the daemon's rule gives it. */
	readonly run: VoiceOptions;
	/** What 시험 듣기 sends: the voice by name, whoever picked it. The channel on the screen may not be the video's yet. */
	readonly sample: VoiceOptions | undefined;
	/** The settings changed. */
	change(next: VoiceChoice): void;
	/** Picks a voice preset for this video only; `BY_RULE` goes back to the rule. */
	pick(preset: string): void;
}

export function useNarrator({
	projectId,
	style,
	language,
	channel,
	voices,
	models,
	presets: { presets, error: presetsError },
}: {
	projectId: string;
	/** The style that reads; undefined where nothing is narrated. */
	style: string | undefined;
	language: string;
	channel: VideoChannelState;
	/** The voice of the narration that is there. */
	voices: NarrationVoices;
	models: readonly ModelSummary[] | null;
	presets: VoicePresetsState;
}): Narrator {
	const [picked, setPicked] = useState<VoiceChoice>(NO_PICK);
	const [answer, setAnswer] = useState<{
		asked: string;
		rule?: NarrationVoiceAnswer;
		error?: unknown;
	} | null>(null);
	const settings = useSettingsSection();
	const { shown } = channel;
	// asked before the channels are here, the rule would answer for a video that goes to none
	const waits = !style || (!channel.channels && !channel.error);
	const asked = waits
		? ""
		: [style, language, shown?.id, shown?.voice_preset].join("\u0000");
	useEffect(() => {
		// a model's files or key came, or a preset changed: the same question can have another answer
		void [models, presets];
		if (!asked || !style || settings) return;
		return whileLive(
			daemon.narrationVoice(projectId, {
				style,
				language,
				channel: shown?.id ?? "",
			}),
			(rule) => setAnswer({ asked, rule }),
			(error) => setAnswer({ asked, error }),
		);
	}, [projectId, asked, style, language, shown?.id, settings, models, presets]);

	// the voice picked for this video is the one its narration was made with, when the catalog arrives, when a narration is
	// made with another voice, and when an undo brings an older one back; a narration the rule gave its voice follows the
	// rule. One made before #2290 does not say who gave its voice: it was picked when the video, its channel left aside,
	// would be read with another. Once for each made voice: a list that is read again leaves what the person picked
	// meanwhile
	const seeded = useRef("");
	const madeKey = voices.now
		? [voiceKey(voices.now), voices.from].join("\u0000")
		: "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: follow the made voice and the lists only
	useEffect(() => {
		const { now, from, rate } = voices;
		if (!now) seeded.current = "";
		if (!now || !models || !style || seeded.current === madeKey) return;
		if (!presets && !presetsError) return;
		const start = (ownPick: boolean) => {
			const seed = ownPick
				? choiceOfRecord(models, presets, language, now, rate)
				: NO_PICK;
			if (!seed) return;
			seeded.current = madeKey;
			setPicked((v) => ({
				...seed,
				// a preset picked for the voice just made stays picked
				...(v.preset && v.model === seed.model && v.voice === seed.voice
					? { preset: v.preset }
					: {}),
				alignModel: v.alignModel,
			}));
		};
		if (from) {
			start(from === "video");
			return;
		}
		return whileLive(
			daemon.narrationVoice(projectId, { style, language, channel: "" }),
			(plain) => start(voiceKey(plain) !== voiceKey(now)),
			() => start(true),
		);
	}, [madeKey, models, presets, presetsError]);

	const own = picked.model !== "";
	const now = answer?.asked === asked ? answer : null;
	const rule = now?.rule;
	const choice: VoiceChoice =
		own || !rule
			? picked
			: {
					model: rule.model,
					voice: rule.voice.name ?? "",
					alignModel: picked.alignModel,
					preset: rule.preset?.id ?? "",
				};
	const run = voiceOptions(models ?? [], language, picked);
	const preset = own ? presetById(presets, picked.preset) : undefined;
	const model = chosenModel(models ?? [], language, choice);
	const ownVoice: Pick<VoiceRecord, "model" | "voice"> = {
		model: picked.model,
		voice: {
			mode: (model?.voice_mode ?? "preset") as VoiceRecord["voice"]["mode"],
			name: voiceOf(model, language, choice),
		},
	};
	return {
		rule,
		error: now?.error,
		own,
		choice,
		name: own
			? (preset?.label ?? voiceName(presets, models, language, ownVoice))
			: rule && ruleVoiceName(rule, presets, models),
		rate: own ? preset?.rate : rule?.rate,
		run,
		sample: own
			? run
			: rule && {
					...(rule.preset ? { preset: rule.preset.id } : {}),
					model: rule.model,
					voiceMode: rule.voice.mode,
					...(rule.voice.name ? { voice: rule.voice.name } : {}),
					...(rule.voice.instruct ? { instruct: rule.voice.instruct } : {}),
					rate: rule.rate,
				},
		change: (next) =>
			setPicked(
				// the word-time model is no part of the voice: changing it alone leaves the rule in force
				next.model === choice.model &&
					next.voice === choice.voice &&
					(next.preset ?? "") === (choice.preset ?? "")
					? { ...picked, alignModel: next.alignModel }
					: next,
			),
		pick: (id) => {
			const chosen = presetById(presets, id);
			setPicked((v) => ({
				...(chosen ? choiceOfPreset(chosen) : NO_PICK),
				alignModel: v.alignModel,
			}));
		},
	};
}
