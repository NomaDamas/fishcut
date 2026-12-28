// The worker of a frame's 기본 소리 (default-sounds.ts is the daemon side): the sound's file on this machine, or the one
// pin fetched for it, copied into the project's import folder. The worker never sees the document.
import { basename, join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import type { StarterSound } from "@fishcut/core/library/starter-sounds";
import type { FetchedDefault } from "./default-sounds.ts";
import { importKind, importName, placeCopy } from "./import-file.ts";
import { MediaCache } from "./media-cache.ts";
import { providerFailure } from "./provider-work.ts";
import { fetchStarter } from "./starter-sounds-work.ts";
import type { WorkerJob } from "./worker.ts";

/** A sound placed in the project's import folder, as `placeCopy` answers. */
export type ImportedSound = Awaited<ReturnType<typeof placeCopy>>;

export const defaultSoundWorker: WorkerJob = {
	type: "frame.default_sound",
	async run(params, ctx) {
		const root = String(params.library_root);
		const pin = params.pin as unknown as StarterSound | null;
		let file = typeof params.file === "string" ? params.file : undefined;
		let installed: FetchedDefault["installed"] = null;
		if (file === undefined) {
			if (!pin) throw new Error("not_found: no file and nothing to fetch");
			ctx.progress(0.1, pin.title);
			installed = await fetchStarter(pin, root, ctx).catch(providerFailure);
			file = join(root, installed.path);
		}
		const { metadata } = await new MediaCache(
			join(ctx.dataDir, "cache", "media"),
		).get(file);
		const name = importName(String(params.file_name ?? basename(file)));
		if (importKind(name, metadata) !== "audio")
			throw new Error(`bad_result: ${name} is not a sound`);
		ctx.signal.throwIfAborted();
		const sound = await placeCopy(
			file,
			name,
			metadata,
			String(params.project_dir),
			ctx,
		);
		ctx.progress(1, "sound ready");
		const result: FetchedDefault = { installed, sound };
		return result as unknown as Json;
	},
};
