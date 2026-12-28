import type { VideoDocument } from "@fishcut/core/document";
import type { TextTable } from "@fishcut/core/planner";
import type { FontInfo } from "@/shared/api/daemon.ts";
import { loadFonts } from "@/shared/lib/compositor/fonts.ts";
import { FrameRenderer } from "@/shared/lib/compositor/frame-renderer.ts";

/** Render the selected export snapshot without moving or borrowing the editor's preview. */
export async function exportCover(
	doc: VideoDocument,
	timeUs: number,
	table: TextTable,
	fonts: readonly FontInfo[],
	mediaUrl: (id: string) => string,
	lutUrl?: (path: string) => string,
): Promise<string> {
	const canvas = document.createElement("canvas");
	const renderer = new FrameRenderer({
		canvas,
		mediaUrl,
		...(lutUrl ? { lutUrl } : {}),
	});
	try {
		await loadFonts(fonts);
		renderer.setDocument(doc, table);
		await renderer.draw(renderer.frameAt(timeUs));
		return canvas.toDataURL("image/png");
	} finally {
		renderer.dispose();
	}
}
