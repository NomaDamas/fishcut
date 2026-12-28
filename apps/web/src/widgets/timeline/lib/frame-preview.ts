/** Extra timeline pixels kept warm on either side of the horizontal viewport. */
export const FRAME_PREVIEW_OVERSCAN_PX = 512;

/** Whether a segment is close enough to the viewport to start decoding its frame previews. */
export function framePreviewVisible(
	left: number,
	width: number,
	viewFrom: number,
	viewTo: number,
): boolean {
	return (
		left + width >= viewFrom - FRAME_PREVIEW_OVERSCAN_PX &&
		left <= viewTo + FRAME_PREVIEW_OVERSCAN_PX
	);
}
