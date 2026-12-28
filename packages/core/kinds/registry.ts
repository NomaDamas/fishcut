// Open-closed registry: adding a kind means registering a class, the document code never switches on kind ids.
import type { KindLookup } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import type { Kind } from "./kind.ts";

const KIND_ID = /^[a-z][a-z0-9-]{0,31}$/;

export class KindRegistry implements KindLookup {
	readonly #kinds = new Map<string, Kind>();

	register(kind: Kind): this {
		if (!KIND_ID.test(kind.id))
			throw new Error(`kind id "${kind.id}" must match ${KIND_ID.source}`);
		if (this.#kinds.has(kind.id))
			throw new Error(`kind "${kind.id}" is already registered`);
		this.#kinds.set(kind.id, kind);
		return this;
	}

	get(id: string): Kind | undefined {
		return this.#kinds.get(id);
	}

	has(id: string): boolean {
		return this.#kinds.has(id);
	}

	list(): Kind[] {
		return [...this.#kinds.values()];
	}

	describe(): Json {
		return this.list().map((k) => k.describe());
	}
}
