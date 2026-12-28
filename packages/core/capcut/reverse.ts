// CapCut 9.8 stores a complete backwards video and counts source_timerange from its start.
import { asObj } from "./mapping.ts";

export interface ReverseUse {
	readonly reverse: boolean;
	readonly forward: boolean;
}

export function reverseUses(tracks: unknown): Map<string, ReverseUse> {
	const uses = new Map<string, ReverseUse>();
	for (const raw of Array.isArray(tracks) ? tracks : []) {
		const segments = asObj(raw)?.segments;
		for (const item of Array.isArray(segments) ? segments : []) {
			const segment = asObj(item);
			const id = segment?.material_id;
			if (typeof id !== "string") continue;
			const used = uses.get(id);
			uses.set(id, {
				reverse: used?.reverse === true || segment?.reverse === true,
				forward: used?.forward === true || segment?.reverse !== true,
			});
		}
	}
	return uses;
}

export function reverseMedia(
	material: unknown,
	use: ReverseUse,
): string | undefined {
	const video = asObj(material);
	if (
		!use.reverse ||
		use.forward ||
		video?.type !== "video" ||
		video.has_audio !== false ||
		video.reverse_intensifies_path ||
		typeof video.reverse_path !== "string" ||
		!video.reverse_path
	)
		return undefined;
	return video.reverse_path;
}
