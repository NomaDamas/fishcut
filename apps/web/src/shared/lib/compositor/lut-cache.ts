// The preview's colour lookup tables, read from the daemon and decoded by core's `loadLut`: the same policy as the
// export page (a table that cannot be read is drawn without the filter and reported, never an error).
import { type Lut3D, loadLut } from "@fishcut/core/compositor";

import { waitForPreview } from "./preview-wait.ts";

export class LutCache {
	readonly #tables = new Map<string, Promise<Lut3D | undefined>>();
	/** Paths that failed under the current document: not asked again until `reset` (a new document may fix them). */
	readonly #reported = new Set<string>();

	constructor(
		private readonly url: (path: string) => string,
		private readonly onMissing: (path: string, reason: string) => void,
		private readonly fetchFile: typeof fetch = fetch.bind(globalThis),
		private readonly waitMs = 1500,
	) {}

	/** The table at `path`, or undefined (drawn without). A success is kept; a failure is kept only until `reset`. */
	get(path: string): Promise<Lut3D | undefined> {
		let hit = this.#tables.get(path);
		if (!hit) {
			const controller = new AbortController();
			const table = loadLut(path, async () => {
				const response = await this.fetchFile(this.url(path), {
					signal: controller.signal,
				});
				if (!response.ok) return undefined;
				return new Uint8Array(await response.arrayBuffer());
			});
			// Bound decoding too: a browser image decoder can stall even after all bytes arrive.
			hit = waitForPreview(table, undefined, this.waitMs)
				.catch((error: unknown) => {
					controller.abort();
					return {
						missing: path,
						reason: error instanceof Error ? error.message : String(error),
					};
				})
				.then((loaded) => {
					if ("lut" in loaded) return loaded.lut;
					if (!this.#reported.has(path)) {
						this.#reported.add(path);
						this.onMissing(loaded.missing, loaded.reason);
					}
					return undefined;
				});
			this.#tables.set(path, hit);
		}
		return hit;
	}

	/** Forgets the failures (the document changed, or the CapCut files did): the next frame asks again. */
	reset(): void {
		for (const path of this.#reported) this.#tables.delete(path);
		this.#reported.clear();
	}
}
