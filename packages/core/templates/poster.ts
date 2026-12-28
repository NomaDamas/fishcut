// The moment a 9:16 poster shows (#774, #1957): one frame at POSTER_AT of the document's duration. The script styles'
// example posters (scripts/proof/lib/style-posters.ts) and the projects' posters on the video cards (apps/server
// src/project-posters.ts) both take their frame here, so the two kinds of poster show the same moment of a video.
// 40% rather than the first frame: a letterbox video opens on its title card, whose backing covers the screen and whose
// words animate in, so the first frames of every letterbox project look alike and can be half drawn.
import type { VideoDocument } from "../document/index.ts";
import { Planner } from "../planner/index.ts";

/** Where in the document a poster is taken, as a fraction of its duration. */
export const POSTER_AT = 0.4;

/** The output frame a poster of `doc` shows, or null for a document with no frames (an empty timeline). */
export function posterFrame(doc: VideoDocument): number | null {
	const planner = new Planner(doc);
	if (planner.frames === 0) return null;
	const fps = doc.canvas.fps.num / doc.canvas.fps.den;
	const seconds = planner.duration / 1e6;
	return Math.min(planner.frames - 1, Math.round(seconds * POSTER_AT * fps));
}
