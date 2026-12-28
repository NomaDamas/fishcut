// Which voice would read this project's narration, and why, before one is made (#2290). The rule itself is in
// `narratorRequest`; the screen, `fishcut speech voice` and the AI workroom ask here instead of having it too.
//   GET /api/projects/:id/speech/voice   ?style= &preset= &voice= &voice_mode= &instruct= &model= &language= &rate=
//                                        as `speech.synthesize` takes them, and
//                                        ?channel=<id or name> to ask about that channel instead of the one picked for
//                                        the video (empty: about none). Reads the state file, no key and no keychain
import { type Json, truthy } from "@fishcut/core/kernel";
import { ApiProvider, type ProviderSet } from "@fishcut/core/providers";
import type { Channel, PublishingStore } from "@fishcut/core/publishing";
import { apiError } from "../errors.ts";
import { only } from "../job-params.ts";
import type { Project } from "../project.ts";
import { type NarratorRequest, narratorRequest } from "./speech-request.ts";
import type { VoicePresetStore } from "./voice-presets.ts";

/**
 * What the caller should know when it named no voice and no channel's default voice reads: an agent that forgot the
 * channel hears of it here, not from the person who hears the wrong voice. Undefined when there is nothing to say.
 */
export function voiceNote(
	{ from, unused, lang }: NarratorRequest,
	channel: Channel | undefined,
	publishing: PublishingStore,
): string | undefined {
	if (from === "video" || from === "channel") return undefined;
	if (!channel)
		return publishing.state().channels.some((c) => c.defaults?.voicePreset)
			? "no channel is picked for this video, so no channel's default voice reads it (publish channel <channel> picks one)"
			: undefined;
	switch (unused) {
		case "unset":
			return `the channel "${channel.name}" has no default voice (a person sets one in 설정 > 게시, or with publish defaults ${channel.id} --params '{"voice_preset":"<id>"}')`;
		case "language":
			return `the default voice of the channel "${channel.name}" does not speak ${lang}`;
		default:
			return undefined;
	}
}

export function narrationVoice(
	set: ProviderSet,
	project: Pick<Project, "doc" | "dir">,
	query: URLSearchParams,
	presets: VoicePresetStore,
	publishing: PublishingStore,
): { [key: string]: Json } {
	const { channel: ref, rate, ...named } = Object.fromEntries(query);
	only(named, [
		"style",
		"preset",
		"voice",
		"voice_mode",
		"instruct",
		"model",
		"language",
	]);
	const channel =
		ref === undefined
			? publishing.videoChannel(project.dir).channel
			: publishing.findChannel(ref);
	if (ref && !channel)
		throw apiError(
			404,
			"no_channel",
			`no channel "${ref}" (\`publish channels\`)`,
		);
	const request = narratorRequest(
		set,
		project,
		{ ...named, ...(rate === undefined ? {} : { rate: Number(rate) }) },
		presets,
		channel,
	);
	const { narrator, preset } = request;
	const served = set.registry.get(narrator.provider);
	return {
		language: request.lang,
		voice_from: request.from,
		preset: preset ? { id: preset.id, label: preset.label } : null,
		model: narrator.model.id,
		voice: narrator.voice as unknown as Json,
		rate: request.rate,
		paid: served instanceof ApiProvider && served.paid,
		channel: channel
			? {
					id: channel.id,
					platform: channel.platform,
					name: channel.name,
					unused: request.unused ?? null,
				}
			: null,
		...truthy({ note: voiceNote(request, channel, publishing) }),
	};
}
