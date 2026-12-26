// 크게 보이기 (glossary, #1672): the one command the inspector's switch sends. The CLI sends the same JSON (`fishcut
// apply`); the daemon places the segment, marks it and empties the title lines for its span in one history entry.
import type { Segment } from "@fishcut/core/document";
import type { CommandJson } from "@/shared/api";

/** 크게 보이기 on or off for a picture or clip of the frame's screen track. */
export const enlargedCommand = (
	segmentId: string,
	enlarged: boolean,
): CommandJson => ({
	type: "segment.set_enlarged",
	params: { segment_id: segmentId, enlarged },
});

/** Is the segment marked 크게 보이기 (the switch's state; where it may be set is core's `enlargeProblem`)? */
export const isMarkedEnlarged = (segment: Segment): boolean =>
	segment.props.enlarged === true;
