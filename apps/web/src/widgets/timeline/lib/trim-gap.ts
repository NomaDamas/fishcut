// A trim of the main track with its magnet on that shortens the clip before one bound to script words leaves a gap
// there: the magnet cannot pull a bound clip. The daemon takes the trim (#1814, the user's choice of 2026-12-03:
// take it, leave the gap, warn on the screen), and the screen says so in the edit band once the drag is let go,
// since a black gap is easy to miss on a zoomed-out timeline. The daemon's answer carries no warnings, so the CLI
// does not get this sentence; its `style check` reports the same gap as `screen_gap` on a styled project.

import { widerGapBeforePinned } from "@fishcut/core/commands";
import { magnetWorks, type VideoDocument } from "@fishcut/core/document";
import { segmentLabel } from "@/entities/project";
import { formatSeconds } from "@/shared/lib";

/**
 * The band's sentence when the trim from `before` to `after` widened the gap before a clip bound to words on the
 * track `trackId`, else undefined (another track, the magnet off or not working, no bound clip after it, or a trim
 * that grew the clip).
 */
export function trimGapWarning(
	before: VideoDocument,
	after: VideoDocument,
	trackId: string,
): string | undefined {
	const was = before.tracks.find((t) => t.id === trackId);
	const now = after.tracks.find((t) => t.id === trackId);
	if (!was || !now || !magnetWorks(was)) return undefined;
	const wider = widerGapBeforePinned(was, now);
	if (!wider) return undefined;
	const bound = now.segments.find((s) => s.id === wider.segmentId);
	const name = bound ? segmentLabel(after, bound) : wider.segmentId;
	return `${name} 앞에 ${formatSeconds(wider.widenedUs)} 틈이 남았습니다. 단어에 묶인 조각이라 자석이 당기지 않습니다`;
}
