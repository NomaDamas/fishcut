// The fonts the daemon laid the document's text out with, as page FontFaces. Each picked file is registered
// under the exact weight the document asks for, so Chromium never runs its own weight matching and the glyph
// shapes come from the file HarfBuzz measured (the export renderer does the same). The latest requested version owns each (family, weight).
import type { FontInfo } from "../../api/daemon.ts";

import { checkPreviewAbort, waitForPreview } from "./preview-wait.ts";

interface FaceSlot {
	active?: { url: string; face: FontFace };
	pending?: {
		url: string;
		controller: AbortController;
		promise: Promise<void>;
	};
}

const slots = new Map<string, FaceSlot>();
const FONT_WAIT_MS = 12_000;

async function readFace(f: FontInfo, signal: AbortSignal): Promise<FontFace> {
	const res = await fetch(f.url, { credentials: "same-origin", signal });
	if (!res.ok)
		throw new Error(`${f.family} 파일을 받지 못했습니다 (${res.status})`);
	const face = new FontFace(f.family, await res.arrayBuffer(), {
		weight: String(f.weight),
	});
	return face.load();
}

function loadFace(f: FontInfo): Promise<void> {
	const key = `${f.family}#${f.weight}`;
	const slot = slots.get(key) ?? {};
	slots.set(key, slot);
	if (slot.pending?.url === f.url) return slot.pending.promise;
	slot.pending?.controller.abort();
	slot.pending = undefined;
	if (slot.active?.url === f.url) return Promise.resolve();
	const controller = new AbortController();
	const promise = waitForPreview(
		readFace(f, controller.signal),
		controller.signal,
		FONT_WAIT_MS,
	)
		.then((face) => {
			checkPreviewAbort(controller.signal);
			document.fonts.add(face);
			if (slot.active) document.fonts.delete(slot.active.face);
			slot.active = { url: f.url, face };
		})
		.finally(() => {
			controller.abort();
			if (slot.pending?.controller === controller) {
				slot.pending = undefined;
				if (!slot.active) slots.delete(key);
			}
		});
	slot.pending = { url: f.url, controller, promise };
	return promise;
}

export async function loadFonts(
	fonts: readonly FontInfo[],
	signal?: AbortSignal,
): Promise<void> {
	checkPreviewAbort(signal);
	const complete = Promise.all(fonts.map(loadFace));
	// One caller can leave without cancelling the face shared with other previews.
	if (signal) await waitForPreview(complete, signal, FONT_WAIT_MS);
	else await complete;
}
