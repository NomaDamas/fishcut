// Shared provider discovery contract. Metadata never carries credentials or implies a successful generation.
import type { Json } from "../kernel/index.ts";
import type { ModelEntry } from "./catalog.ts";
import type { ModelPrice } from "./cost.ts";

export interface ProviderOption {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly type: "enum" | "number" | "boolean";
	readonly values?: readonly {
		id: string;
		label: string;
		languages?: readonly string[];
		/** Internal: the service's sample address. The daemon keeps it and never sends it to a page (`preview` says one exists). */
		preview_url?: string;
		/** A free voice sample can be heard (미리듣기); the address stays in the daemon. */
		preview?: boolean;
	}[];
	readonly min?: number;
	readonly max?: number;
	readonly executable: boolean;
}
export interface DiscoveredModel {
	readonly supports_instruct?: boolean;
	readonly id: string;
	readonly provider_model_id: string;
	readonly label: string;
	readonly description?: string;
	readonly capability: string;
	readonly languages: readonly string[];
	readonly source: "live" | "catalog" | "local";
	readonly supported: boolean;
	/** This adapter validates and consumes a user-selected model folder. */
	readonly folder_configurable: boolean;
	/** The catalog has local weights that an explicit model preparation action can fetch. */
	readonly downloadable?: boolean;
	readonly availability: "installed" | "missing" | "unknown";
	readonly reason: string | null;
	readonly options: readonly ProviderOption[];
	/** Internal trusted execution template; omitted from HTTP responses. */
	readonly entry?: ModelEntry;
	/**
	 * Only in the daemon's HTTP answer, from `entry`: the model's price (예상 금액, `cost.ts`) and the run options it
	 * starts with (`generation_defaults`), so a screen can estimate before the person confirms. Absent = no price known.
	 */
	readonly price?: ModelPrice;
	readonly price_defaults?: { readonly [option: string]: Json };
}
export interface ProviderConfig {
	readonly model_paths: Readonly<Record<string, string>>;
}
export interface ProviderDiscovery {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly runs: "local" | "api";
	/** API provider: the key it needs, by its name in api-keys.json (never a value). */
	readonly key_name?: string;
	/** Local provider that needs a server the person starts (ComfyUI); omitted = false. The editor hides it while it is not ready. */
	readonly needs_server?: boolean;
	readonly capabilities: readonly string[];
	readonly connection:
		| "unchecked"
		| "connected"
		| "unreachable"
		| "rejected"
		| "key_missing"
		| "unsupported";
	readonly tools: "available" | "missing" | "unknown";
	readonly source: "live" | "cache" | "catalog" | "local";
	readonly checked_at: string | null;
	readonly stale: boolean;
	readonly complete: boolean;
	readonly next_cursor: string | null;
	readonly retry_after: string | null;
	readonly error: { code: string; message: string } | null;
	readonly config: ProviderConfig;
	readonly models: readonly DiscoveredModel[];
}
export interface DiscoveryContext {
	readonly models: readonly ModelEntry[];
	readonly config: ProviderConfig;
	readonly signal: AbortSignal;
}
export interface DiscoveryResult {
	readonly models: readonly DiscoveredModel[];
	readonly connection: ProviderDiscovery["connection"];
	readonly tools: ProviderDiscovery["tools"];
	readonly source: "live" | "catalog" | "local";
	readonly note?: string;
	readonly complete?: boolean;
	readonly next_cursor?: string;
}
export type SelectedOptions = Readonly<Record<string, Json>>;
