// The newer model lists of the connected services (#2894), in Fishcut's data folder. Pi's server says for each model where
// its requests go, and they carry the person's key or sign-in. A model at an address that Pi does not ship for that
// service is therefore never given out: a wrong answer from that server must not decide where a key is sent.
import { readFileSync } from "node:fs";
import type { ModelsStore, ModelsStoreEntry } from "@earendil-works/pi-ai";
import { plainAddress, shippedProviders } from "./pi-provider-connect.ts";
import { atomicWriteFile } from "./storage.ts";

/** Its list comes from its own server and with its own sign-in, like that of a gateway the person added. */
const OWN_LIST = "radius";

export class PiModelLists implements ModelsStore {
	#lists: Record<string, ModelsStoreEntry> | undefined;

	constructor(private readonly path: string) {}

	#saved(): Record<string, ModelsStoreEntry> {
		if (this.#lists) return this.#lists;
		let lists: unknown;
		try {
			lists = JSON.parse(readFileSync(this.path, "utf8"));
		} catch {
			// no list yet, or a file nobody can read: the next answer replaces it
		}
		this.#lists = Object.fromEntries(
			Object.entries(Object(lists)).filter(([, entry]) =>
				Array.isArray(Object(entry).models),
			),
		) as Record<string, ModelsStoreEntry>;
		return this.#lists;
	}

	#save(lists: Record<string, ModelsStoreEntry>): void {
		this.#lists = lists;
		atomicWriteFile(this.path, JSON.stringify(lists), 0o600);
	}

	/** Checked here and not when it is written: a later Pi may ship an address that this one does not. */
	async read(provider: string): Promise<ModelsStoreEntry | undefined> {
		const entry = this.#saved()[provider];
		if (!entry) return undefined;
		const own = (await shippedProviders()).get(provider);
		if (!own || provider === OWN_LIST) return entry;
		return {
			...entry,
			models: entry.models.filter(
				({ baseUrl }) =>
					typeof baseUrl === "string" &&
					own.addresses.has(plainAddress(baseUrl)),
			),
		};
	}

	async write(provider: string, entry: ModelsStoreEntry): Promise<void> {
		this.#save({ ...this.#saved(), [provider]: entry });
	}

	async delete(provider: string): Promise<void> {
		const { [provider]: _, ...rest } = this.#saved();
		this.#save(rest);
	}
}
