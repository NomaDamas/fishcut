// Daemon-owned metadata cache and user model selections. Never starts a generation or a local runtime.

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import { withCause } from "@fishcut/core/protocol/failure";
import {
	ApiProvider,
	type DiscoveredModel,
	KeyStoreError,
	keyLook,
	type ModelEntry,
	modelListing,
	type modelSummary,
	PROVIDER_SETTINGS_FILE,
	type Provider,
	type ProviderConfig,
	type ProviderDiscovery,
	ProviderError,
	type ProviderSet,
	type ProviderSettings,
	readProviderSettings,
} from "@fishcut/core/providers";
import { apiError, badParams } from "./errors.ts";
import { atomicWriteFile } from "./storage.ts";

const isObject = (v: Json | undefined): v is { [key: string]: Json } =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const TTL_MS = 5 * 60 * 1000;
type Cache = {
	revision: string;
	value: ProviderDiscovery;
	models: readonly DiscoveredModel[];
	expires: number;
};
export class ProviderDiscoveryService {
	readonly file: string;
	readonly settings: ProviderSettings;
	readonly cache = new Map<string, Cache>();
	readonly pending = new Map<string, Promise<ProviderDiscovery>>();
	constructor(
		readonly set: ProviderSet,
		dataDir: string,
		readonly now: () => number = Date.now,
	) {
		this.file = join(dataDir, PROVIDER_SETTINGS_FILE);
		this.settings = readProviderSettings(this.file);
	}
	provider(id: string) {
		const p = this.set.registry.get(id);
		if (!p)
			throw apiError(404, "unknown_provider", "공급자를 찾을 수 없습니다");
		return p;
	}
	private config(id: string): ProviderConfig {
		return this.settings.configs[id] ?? { model_paths: {} };
	}
	private revision(id: string): string {
		let key: string;
		try {
			key = this.provider(id).discoveryRevision();
		} catch (error) {
			// a keychain that gives no answer: not the account a kept list was read with, as far as anyone can tell
			if (!(error instanceof KeyStoreError)) throw error;
			key = error.code;
		}
		return `${key}:${JSON.stringify(this.config(id))}`;
	}
	/** Whether a provider's key is there, for its row (`keyLook`); undefined for one that runs on this computer. */
	private key(p: Provider) {
		return p instanceof ApiProvider ? keyLook(() => p.keyPresent()) : undefined;
	}
	private catalog(id: string): DiscoveredModel[] {
		const p = this.provider(id);
		return this.set.catalog
			.list()
			.filter(
				(m) =>
					m.served_by === id &&
					!m.id.startsWith("selected-") &&
					m.params.discovery_latest !== false,
			)
			.map((m) => p.inspectModel(m, this.config(id).model_paths[m.id]));
	}
	private publicModels(models: readonly DiscoveredModel[]): DiscoveredModel[] {
		// a voice sample's address stays in the daemon; the page gets `preview: true` and asks the daemon for the audio
		return models.map(({ entry, ...m }) => ({
			...m,
			// the price and the options it depends on, for the screen's estimate (the entry itself stays here)
			...(entry?.price
				? {
						price: entry.price,
						...(isObject(entry.params.generation_defaults)
							? { price_defaults: entry.params.generation_defaults }
							: {}),
					}
				: {}),
			options: m.options.map((o) =>
				o.values?.some((v) => v.preview_url)
					? {
							...o,
							values: o.values.map(({ preview_url, ...v }) =>
								preview_url ? { ...v, preview: true } : v,
							),
						}
					: o,
			),
		}));
	}
	/** The sample address of one listed voice, from the cached list (never fetched here); undefined when it has none. */
	previewAddress(id: string, voiceId: string): string | undefined {
		for (const m of this.cache.get(id)?.models ?? [])
			for (const o of m.options)
				if (o.id === "voice")
					for (const v of o.values ?? [])
						if (v.id === voiceId && v.preview_url) return v.preview_url;
		return undefined;
	}

	get(id: string): ProviderDiscovery {
		const p = this.provider(id);
		const revision = this.revision(id);
		const cached = this.cache.get(id);
		if (cached && cached.revision !== revision) this.cache.delete(id);
		else if (cached)
			return {
				...cached.value,
				source: "cache",
				stale: cached.value.stale || this.now() > cached.expires,
			};
		const key = this.key(p);
		return {
			id,
			label: p.label,
			description: p.description,
			runs: p.runs,
			...(p instanceof ApiProvider && p.keyName ? { key_name: p.keyName } : {}),
			...(p.needsServer ? { needs_server: true } : {}),
			capabilities: p.capabilities,
			connection: key?.trouble
				? "unreachable"
				: key?.present === false
					? "key_missing"
					: "unchecked",
			tools: "unknown",
			source: "catalog",
			checked_at: null,
			stale: false,
			complete: true,
			next_cursor: null,
			retry_after: null,
			error: key?.trouble
				? { code: key.trouble.code, message: key.trouble.message }
				: null,
			config: this.config(id),
			models: this.publicModels(this.catalog(id)),
		};
	}
	list(): ProviderDiscovery[] {
		return this.set.registry.list().map((p) => this.get(p.id));
	}
	/**
	 * Hydrate only the requested provider; fresh results (including failures) avoid repeated mount requests. A tool that
	 * was not on this machine is looked for again: that costs a look at PATH, and the person who read that it is missing
	 * installs it in a terminal and comes back.
	 */
	async ensure(id: string): Promise<ProviderDiscovery> {
		const current = this.get(id); // invalidates any previous credential revision
		const provider = this.provider(id);
		if (this.key(provider)?.present === false) return current;
		const cached = this.cache.get(id);
		if (
			cached &&
			this.now() < cached.expires &&
			(cached.value.tools !== "missing" || provider.needsServer)
		)
			return current;
		return this.refresh(id);
	}
	async refresh(id: string): Promise<ProviderDiscovery> {
		const revision = this.revision(id);
		const pendingKey = `${id}:${revision}`;
		const pending = this.pending.get(pendingKey);
		if (pending) return pending;
		const run = this.fetch(id, revision).finally(() =>
			this.pending.delete(pendingKey),
		);
		this.pending.set(pendingKey, run);
		return run;
	}
	private async fetch(
		id: string,
		revision: string,
	): Promise<ProviderDiscovery> {
		const p = this.provider(id);
		const previous = this.get(id);
		let value: ProviderDiscovery;
		let models: readonly DiscoveredModel[] = [];
		try {
			const result = await p.discover({
				models: this.set.catalog
					.list()
					.filter(
						(m) =>
							m.served_by === id &&
							!m.id.startsWith("selected-") &&
							m.params.discovery_latest !== false,
					),
				config: this.config(id),
				signal: AbortSignal.timeout(8000),
			});
			models = result.models;
			value = {
				...previous,
				connection: result.connection,
				tools: result.tools,
				source: result.source,
				checked_at: new Date(this.now()).toISOString(),
				stale: false,
				complete: result.complete ?? true,
				next_cursor: result.next_cursor ?? null,
				retry_after: null,
				error: result.note ? { code: "notice", message: result.note } : null,
				models: this.publicModels(models),
			};
		} catch (error) {
			const known =
				error instanceof ProviderError || error instanceof KeyStoreError
					? error
					: undefined;
			const code = known?.code ?? "bad_metadata";
			const old = this.cache.get(id);
			models = old?.revision === revision ? old.models : this.catalog(id);
			value = {
				...previous,
				connection:
					code === "key_missing"
						? "key_missing"
						: code === "key_rejected"
							? "rejected"
							: code === "metadata_unsupported"
								? "unsupported"
								: "unreachable",
				stale: previous.checked_at !== null,
				retry_after:
					error instanceof ProviderError ? (error.retryAfter ?? null) : null,
				error: {
					code,
					message: known?.message ?? "목록 응답을 읽을 수 없습니다",
				},
				models: this.publicModels(models),
			};
		}
		// A key changed while the old account request was in flight: never publish its response.
		if (this.revision(id) !== revision) return this.get(id);
		this.cache.set(id, {
			revision,
			value,
			models,
			expires: this.now() + TTL_MS,
		});
		return value;
	}
	configure(id: string, raw: unknown): ProviderDiscovery {
		const p = this.provider(id);
		if (p.runs !== "local")
			throw badParams("모델 폴더는 로컬 공급자에만 지정합니다");
		if (!raw || typeof raw !== "object" || Array.isArray(raw))
			throw badParams("model_paths가 필요합니다");
		const paths: Record<string, string> = {};
		for (const [model, path] of Object.entries(raw)) {
			const known = this.set.catalog.get(model);
			if (!known || known.served_by !== id || model.startsWith("selected-"))
				throw badParams("등록된 모델을 선택하세요");
			if (!p.inspectModel(known).folder_configurable)
				throw badParams("이 모델은 폴더 지정을 지원하지 않습니다");
			if (typeof path !== "string" || !isAbsolute(path) || path.length > 4096)
				throw badParams("절대 모델 폴더 경로가 필요합니다");
			let folder: boolean;
			try {
				folder = statSync(path).isDirectory();
			} catch (error) {
				throw badParams(
					withCause("모델 폴더를 읽을 수 없습니다", error, "원인 미확인"),
				);
			}
			if (!folder)
				throw badParams("모델 폴더를 읽을 수 없습니다 (폴더가 아닙니다)");
			paths[model] = path;
		}
		const previous = this.settings.configs[id];
		this.settings.configs[id] = { model_paths: paths };
		try {
			this.save();
		} catch (error) {
			if (previous) this.settings.configs[id] = previous;
			else delete this.settings.configs[id];
			throw error;
		}
		this.cache.delete(id);
		return this.get(id);
	}
	select(
		id: string,
		modelId: unknown,
		rawOptions: unknown,
	): ReturnType<typeof modelSummary> {
		this.get(id);
		const cache = this.cache.get(id);
		const model =
			cache?.models.find((m) => m.id === modelId) ??
			this.catalog(id).find((m) => m.id === modelId);
		if (!model?.supported || !model.entry)
			throw apiError(
				400,
				"unsupported_model",
				"현재 Fishcut에서 실행할 수 없는 모델입니다",
			);
		if (this.provider(id).runs === "local" && model.availability === "missing")
			throw apiError(400, "model_missing", "필수 모델 파일을 확인하세요");
		const raw = rawOptions ?? {};
		if (typeof raw !== "object" || raw === null || Array.isArray(raw))
			throw badParams("options는 객체여야 합니다");
		const options: Record<string, Json> = {};
		for (const [key, value] of Object.entries(raw)) {
			const spec = model.options.find(
				(o) => o.id === key && o.executable && o.id !== "voice",
			);
			if (
				!spec ||
				(spec.type === "enum" && !spec.values?.some((v) => v.id === value)) ||
				(spec.type === "number" &&
					(typeof value !== "number" ||
						!Number.isFinite(value) ||
						(spec.min !== undefined && value < spec.min) ||
						(spec.max !== undefined && value > spec.max))) ||
				(spec.type === "boolean" && typeof value !== "boolean")
			)
				throw badParams(`지원하지 않는 옵션: ${key}`);
			options[key] = value as Json;
		}
		// A selection keeps no price: it is saved, and a price saved here would age on its own while models.json is
		// corrected. A job reads the price from the catalog at the time (`priceOf`, paid-cost.ts). The id is
		// the same as before prices existed, so the clip cache keyed by it is not lost.
		const { price: _price, ...base } = model.entry;
		const identity = JSON.stringify({ provider: id, model: base, options });
		const entry: ModelEntry = {
			...base,
			id: `selected-${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`,
			default_for: [],
			params: {
				...base.params,
				...(Object.keys(options).length ? { discovery_options: options } : {}),
			},
		};
		if (!this.set.catalog.get(entry.id)) {
			this.settings.selected.push(entry);
			try {
				this.save();
			} catch (error) {
				this.settings.selected.pop();
				throw error;
			}
			this.set.catalog.add(entry);
		}
		return modelListing(this.set, entry, () => undefined);
	}
	private save() {
		atomicWriteFile(
			this.file,
			`${JSON.stringify(this.settings, null, 2)}\n`,
			0o600,
		);
	}
}
