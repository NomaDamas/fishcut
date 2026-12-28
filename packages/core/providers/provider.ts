// Provider base and registry. A capability is an interface (TextToSpeech, Alignment, later VisualStage3d); a
// provider is a class that implements one or more capabilities; a model is data in the catalog (models.json)
// that names the provider serving it. Adding a provider = one class registered here; callers never switch on
// provider ids. Providers run on the daemon side (worker processes), never in the browser.

import type { Json } from "../kernel/index.ts";
import type { ModelCatalog, ModelEntry } from "./catalog.ts";
import { catalogModel } from "./discovery-metadata.ts";
import type {
	DiscoveredModel,
	DiscoveryContext,
	DiscoveryResult,
} from "./discovery-types.ts";

/** Machine-readable failure of a provider run. `retryable`: the same request may work later. */
export class ProviderError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly retryable = false,
		readonly retryAfter?: string,
	) {
		super(message);
		this.name = "ProviderError";
	}
}

/** What a run gets besides its request: a private work folder, progress reporting, cancellation. */
export interface RunContext {
	/** Folder the provider may write into; created by the caller, removed by the caller. */
	readonly workDir: string;
	progress?(fraction: number, message?: string): void;
	readonly signal?: AbortSignal;
	/** Something the job record should show: descendants left behind, files left in the work folder. */
	notice?(message: string): void;
	/** The job chose this API provider on purpose, so a paid call is allowed (set by the worker, never by a provider). */
	readonly allowPaid?: boolean;
}

export abstract class Provider {
	/** Stable id, the `served_by` value in the model catalog and `provenance.provider` in documents. */
	abstract readonly id: string;
	abstract readonly label: string;
	readonly description: string = "";
	/** Capability ids this class implements (see capabilities.ts). */
	abstract readonly capabilities: readonly string[];
	/** "local": runs on this machine; "api": calls a remote service. */
	abstract readonly runs: "local" | "api";
	/**
	 * A local provider that talks to a server the person starts themselves (ComfyUI), not to a tool this app runs. The
	 * editor lists such a provider only while the server answers or a model folder is connected (#1231).
	 */
	readonly needsServer: boolean = false;

	implements(capability: string): boolean {
		return this.capabilities.includes(capability);
	}

	/** Can this provider run here (tools installed, keys present)? Cheap; no model loads. */
	async available(): Promise<{ ok: boolean; reason?: string }> {
		return { ok: true };
	}

	/** Metadata only: no model load, download or inference. Providers override folder validation where supported. */
	inspectModel(model: ModelEntry, path?: string): DiscoveredModel {
		return {
			...catalogModel(model),
			source: this.runs === "local" ? "local" : "catalog",
			supported: !path && this.implements(model.capability),
			reason: path
				? "이 공급자는 모델 폴더 지정 방식을 지원하지 않습니다"
				: null,
		};
	}
	async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		const available = await this.available();
		return {
			models: ctx.models.map((m) =>
				this.inspectModel(m, ctx.config.model_paths[m.id]),
			),
			connection: this.runs === "api" ? "unsupported" : "unchecked",
			tools:
				this.runs === "local"
					? available.ok
						? "available"
						: "missing"
					: "unknown",
			source: this.runs === "local" ? "local" : "catalog",
			note: available.reason,
		};
	}
	/** Cache key changes when credentials or connection settings change; contains no raw secret. */
	discoveryRevision(): string {
		return this.id;
	}

	describe(): Json {
		return {
			id: this.id,
			label: this.label,
			capabilities: [...this.capabilities],
			runs: this.runs,
		};
	}
}

const PROVIDER_ID = /^[a-z][a-z0-9_.-]{0,63}$/;

/** The registry and the model catalog a process starts with (`createDefaultProviders` in setup.ts builds it). */
export interface ProviderSet {
	readonly registry: ProviderRegistry;
	readonly catalog: ModelCatalog;
}

/** Open-closed registry. A capability lookup returns the provider typed as that capability's interface. */
export class ProviderRegistry {
	readonly #providers = new Map<string, Provider>();

	register(provider: Provider): this {
		if (!PROVIDER_ID.test(provider.id))
			throw new Error(
				`provider id "${provider.id}" must match ${PROVIDER_ID.source}`,
			);
		if (this.#providers.has(provider.id))
			throw new Error(`provider "${provider.id}" is already registered`);
		this.#providers.set(provider.id, provider);
		return this;
	}

	get(id: string): Provider | undefined {
		return this.#providers.get(id);
	}

	list(): Provider[] {
		return [...this.#providers.values()];
	}

	/** The provider with this id, checked to implement the capability. */
	require<T>(id: string, capability: string): Provider & T {
		const p = this.#providers.get(id);
		if (!p)
			throw new ProviderError(
				"unknown_provider",
				`provider "${id}" is not registered`,
			);
		if (!p.implements(capability))
			throw new ProviderError(
				"wrong_capability",
				`provider "${id}" does not implement ${capability}`,
			);
		return p as Provider & T;
	}

	forCapability(capability: string): Provider[] {
		return this.list().filter((p) => p.implements(capability));
	}

	describe(): Json {
		return this.list().map((p) => p.describe());
	}
}
