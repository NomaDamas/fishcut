// The names people read for the services Fishcut reads and posts to (glossary 게시 채널: "서비스"). Data, routes and the
// CLI keep the lowercase ids (`youtube`); the screen shows these names, never the id (#2195, M4). The names are the core's
// one table (`PLATFORM_LABEL`), so the screen and the CLI's read model say the same thing.
import { PLATFORM_LABEL } from "@fishcut/core/publishing/metrics-read";

const NAMES: Readonly<Record<string, string>> = PLATFORM_LABEL;

/** The service's name as people write it; an id this table does not know is shown as it is. */
export function serviceName(id: string): string {
	return NAMES[id] ?? id;
}

/** A view count in the room a bar, a day or a row has: `433`, `3.5만`, `104만`. */
export function shortCount(value: number): string {
	if (value >= 1_000_000)
		return `${Math.round(value / 10_000).toLocaleString("ko-KR")}만`;
	if (value >= 10_000) return `${Math.round(value / 1000) / 10}만`;
	return Math.round(value).toLocaleString("ko-KR");
}

/** A count in the short Korean form a card has room for (1.2만, 3.4천); the exact number belongs in the detail. */
export function compactCount(value: number): string {
	return new Intl.NumberFormat("ko-KR", {
		notation: "compact",
		maximumFractionDigits: 1,
	}).format(value);
}
