// The `source_video` of a script style (영상 출처, #2541). A skill can be written by a stranger and a template
// snapshot can come from a stranger's 프로젝트 묶음, so every reader takes the field through here. What does not pass
// is dropped: the field or one value of it, never the style, the skill or the document around it.
import { normalizeDiscoveryUrl } from "../discovery/index.ts";
import { defined, plainLine } from "../kernel/index.ts";
import type { Style, StyleSourceVideo } from "./catalog.ts";

const MAX_LINK = 2048;
const MAX_LINE = 200;

/** Text from outside as one line of at most 200 characters, or undefined when nothing to show is left. */
export function sourceLine(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const line = Array.from(plainLine(value).replace(/ {2,}/g, " "))
		.slice(0, MAX_LINE)
		.join("")
		.trim();
	return line === "" ? undefined : line;
}

/** The canonical link of a video page `normalizeDiscoveryUrl` knows, or undefined for any other link. */
function pageLink(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > MAX_LINK) return undefined;
	try {
		return normalizeDiscoveryUrl(value).url;
	} catch {
		return undefined;
	}
}

function isoTime(value: unknown): string | undefined {
	const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
	return Number.isNaN(at) ? undefined : new Date(at).toISOString();
}

/** `value` as a `StyleSourceVideo`, or undefined without a sha256. Other keys are not carried over. */
export function readStyleSourceVideo(
	value: unknown,
): StyleSourceVideo | undefined {
	if (!value || typeof value !== "object") return undefined;
	const v = value as Record<string, unknown>;
	if (typeof v.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(v.sha256))
		return undefined;
	return {
		sha256: v.sha256,
		...defined({
			url: pageLink(v.url),
			title: sourceLine(v.title),
			channel: sourceLine(v.channel),
			recorded_at: isoTime(v.recorded_at),
		}),
	};
}

/** `style` with its `source_video` as `readStyleSourceVideo` gives it, or without the field. */
export function withReadSourceVideo<T extends Style>(style: T): T {
	if (style.source_video === undefined) return style;
	const { source_video, ...rest } = style;
	const read = readStyleSourceVideo(source_video);
	return (read ? { ...rest, source_video: read } : rest) as T;
}
