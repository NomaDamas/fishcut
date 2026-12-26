// Waveform peaks of a project's sound files (#1005): the daemon decodes a file once and answers its peaks (one byte per
// 5 ms of the file, `GET .../media/:asset/peaks`); this module fetches them once per (project, asset, sha256),
// asking again while the daemon says "not ready". The timeline draws them on sound clips (widgets/timeline
// lib/waveform.ts) and the media bin on sound cards (#1141).
import { DaemonError, daemon } from "@/shared/api";

export interface Peaks {
	/** Buckets per second of the file's own time. */
	readonly rate: number;
	/** 0..255 per bucket = 0..1 of full scale. */
	readonly values: Uint8Array;
}

/** How long the page keeps asking for a file the daemon is still decoding. */
const GIVE_UP_MS = 10 * 60_000;
/** Each ask waits this long on the daemon side before it answers "not ready". */
const ASK_WAIT_MS = 2000;

const loaded = new Map<string, Promise<Peaks | null>>();

function decode(base64: string): Uint8Array {
	const bin = atob(base64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function fetchPeaks(
	projectId: string,
	assetId: string,
): Promise<Peaks | null> {
	const end = Date.now() + GIVE_UP_MS;
	for (;;) {
		try {
			const answer = await daemon.peaks(projectId, assetId, ASK_WAIT_MS);
			if (answer.ready)
				return {
					rate: answer.peaks_per_second,
					values: decode(answer.peaks),
				};
			if (Date.now() > end) return null;
			await new Promise((r) => setTimeout(r, answer.retry_ms));
		} catch (error) {
			// no sound, no file, or a file ffmpeg cannot read: the clip keeps its plain colour (until the page
			// reloads; a network hiccup is asked again)
			if (error instanceof DaemonError) return null;
			if (Date.now() > end) return null;
			await new Promise((r) => setTimeout(r, 1000));
		}
	}
}

/** The peaks of an asset's file, or null when it has none. One request chain per (project, asset, bytes). */
export function loadPeaks(
	projectId: string,
	assetId: string,
	sha256: string | undefined,
): Promise<Peaks | null> {
	const key = `${projectId}\n${assetId}\n${sha256 ?? ""}`;
	let p = loaded.get(key);
	if (!p) {
		p = fetchPeaks(projectId, assetId);
		loaded.set(key, p);
	}
	return p;
}
