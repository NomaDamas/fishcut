// Only return display metadata and an optional Instagram preview. The Graph answer
// can also contain temporary download URLs, artwork and paging links with tokens.

import { truthy } from "../kernel/index.ts";
import { INSTAGRAM_ID } from "./instagram-graph.ts";
import type {
	InstagramAudio,
	InstagramAudioQuery,
} from "./instagram-options.ts";
import { PublishError } from "./types.ts";

export function instagramAudioResults(
	audio: unknown,
	type: InstagramAudioQuery["audio_type"],
	token: string,
): InstagramAudio[] {
	if (!Array.isArray(audio))
		throw new PublishError(
			"bad_answer",
			"Instagram did not return an audio list",
		);
	const text = (value: unknown) => {
		if (typeof value !== "string" || value.includes(token)) return undefined;
		return (
			value
				.replace(/[\r\n\t]+/g, " ")
				.trim()
				.slice(0, 300) || undefined
		);
	};
	const out: InstagramAudio[] = [];
	for (const row of audio) {
		if (
			!row ||
			typeof row.audio_id !== "string" ||
			!INSTAGRAM_ID.test(row.audio_id) ||
			row.audio_id === token
		)
			continue;
		if (typeof row.audio_type === "string" && row.audio_type !== type) continue;
		const display_artist = text(row.display_artist);
		const ig_username = text(row.ig_username);
		const duration_in_ms = row.duration_in_ms;
		const preview = text(row.on_platform_audio_preview_link);
		let link: string | undefined;
		if (preview && URL.canParse(preview)) {
			const url = new URL(preview);
			if (
				url.protocol === "https:" &&
				["www.instagram.com", "instagram.com"].includes(url.host) &&
				!url.username &&
				!url.password
			)
				link = url.origin + url.pathname;
		}
		out.push({
			audio_id: row.audio_id,
			audio_type: type,
			title: text(row.title) ?? "",
			...truthy({ display_artist, ig_username }),
			...(Number.isSafeInteger(duration_in_ms) && duration_in_ms >= 0
				? { duration_in_ms }
				: {}),
			...(link ? { on_platform_audio_preview_link: link } : {}),
		});
	}
	if (audio.length && !out.length)
		throw new PublishError(
			"bad_answer",
			"Instagram did not return usable audio identifiers",
		);
	return out;
}
