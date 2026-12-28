// `voice-presets` (glossary 목소리 프리셋, #1675): the shared voice presets of the repository and 내 목소리 프리셋 saved in
// the daemon's data folder (`/api/voice-presets`, apps/server/src/speech/voice-presets.ts), the same store the screen reads:
//   voice-presets [list]                          the shared presets and mine
//   voice-presets save <id> --params JSON         {language, model, voice, rate?, voice_mode?, instruct?, label?}; <id> is my.<name>
//   voice-presets remove <id>                     one of mine (a shared preset is a repository file)
// A preset is used with `speech synthesize --params '{"preset": "<id>"}'`.
import type { Json } from "@fishcut/core/kernel";
import { type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

interface Preset {
	id: string;
	label: string;
	language: string;
	model: string;
	voice?: string;
	voice_mode?: string;
	rate: number;
	instruct?: string;
}

export interface VoicePresetOptions {
	label?: string;
	params?: { [key: string]: unknown };
}

/** What `speech voice` answers (#2290): the voice that would read the project's narration, and the rule that picked it. */
interface NarrationVoice {
	language: string;
	voice_from: "video" | "channel" | "style" | "model";
	preset: { id: string; label: string } | null;
	model: string;
	voice: { mode: string; name?: string };
	rate: number;
	paid: boolean;
	channel: { name: string } | null;
	note?: string;
}

export function narrationVoiceText(a: NarrationVoice): string {
	const from = {
		video: "named for this video",
		channel: `the default voice of the channel "${a.channel?.name ?? ""}"`,
		style: "the script style's voice",
		model: "the model list's default",
	}[a.voice_from];
	return [
		`${a.language}: ${a.model} ${a.voice.name ?? a.voice.mode}${a.preset ? ` (${a.preset.id})` : ""}, ${a.rate} syllables/s${a.paid ? ", paid" : ""}: ${from}`,
		...(a.note ? [a.note] : []),
	].join("\n");
}

const line = (p: Preset) =>
	`${p.id.padEnd(22)} ${p.language}  ${p.model}${p.voice ? ` ${p.voice}` : ""}${p.voice_mode ? ` (${p.voice_mode})` : ""}  rate ${p.rate}${p.instruct ? "  +instruct" : ""}  ${p.label}`;

export async function runVoicePresets(
	args: readonly string[],
	o: VoicePresetOptions,
	client: DaemonClient,
): Promise<Output> {
	const [sub, id] = args;
	if (sub === undefined || sub === "list") {
		const a = await client.requestOk("GET", "/api/voice-presets");
		const shared = a.shared as Preset[];
		const mine = a.mine as Preset[];
		return {
			value: a,
			human: [
				"shared (packages/core/providers/speech/voice-presets.json):",
				...shared.map((p) => `  ${line(p)}`),
				"mine (this machine's data folder):",
				...(mine.length > 0
					? mine.map((p) => `  ${line(p)}`)
					: [
							'  none yet (voice-presets save my.<name> --params \'{"language":"ko","model":"supertonic-3","voice":"F1"}\')',
						]),
			].join("\n"),
		};
	}
	if (sub === "save") {
		if (!id)
			throw failure(
				"usage",
				"voice-presets save needs an id (my.<name>) and --params JSON",
				{ next: ["voice-presets", "--help"] },
			);
		if (!o.params)
			throw failure(
				"usage",
				"voice-presets save needs --params '{language, model, voice, rate?, voice_mode?, instruct?, label?}'",
				{ next: ["voice-presets", "--help"] },
			);
		const { label: inner, ...fields } = o.params;
		const a = await client.requestOk("POST", "/api/voice-presets", {
			...fields,
			id,
			label: String(o.label ?? inner ?? id),
		} as unknown as Json);
		return { value: a, human: `saved ${line(a.preset as Preset)}` };
	}
	if (sub === "remove") {
		if (!id)
			throw failure("usage", "voice-presets remove needs a preset id", {
				next: ["voice-presets", "list"],
			});
		const a = await client.requestOk(
			"DELETE",
			`/api/voice-presets/${encodeURIComponent(id)}`,
		);
		return { value: a, human: `removed ${id}` };
	}
	throw failure("usage", `voice-presets: unknown subcommand "${sub}"`, {
		next: ["--help"],
	});
}
