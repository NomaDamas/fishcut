import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	type Capability,
	KeyStoreError,
	loadProviders,
	ProviderError,
	type RunContext,
} from "@fishcut/core/providers";
import type { WorkerContext } from "./worker.ts";

/** Resolve the provider before its model, as workers report an unknown provider first. */
export function workerProvider<T>(
	params: Readonly<Record<string, Json>>,
	capability: Capability,
	set = loadProviders(),
) {
	const provider = set.registry.require<T>(String(params.provider), capability);
	const model = set.catalog.get(String(params.model));
	if (!model)
		throw new Error(`model "${String(params.model)}" is not in the catalog`);
	return { provider, model };
}

/**
 * What a provider call gets from the worker: its work folder, the job's progress (`scale` of it, the rest being the
 * import that follows), the cancel signal and the notices; `allowPaid` only for a job that chose an API provider.
 */
export function providerRun(
	ctx: WorkerContext,
	workDir: string,
	options: { scale?: number; allowPaid?: boolean } = {},
): RunContext {
	const { scale = 1, allowPaid } = options;
	return {
		workDir,
		progress: (f, m) => ctx.progress(f * scale, m),
		signal: ctx.signal,
		notice: (m) => ctx.notice(m),
		...(allowPaid === undefined ? {} : { allowPaid }),
	};
}

/**
 * A provider's failure, or a key that could not be read, as the plain error a job record shows (`code: message`);
 * anything else goes on as it is.
 */
export function providerFailure(error: unknown): never {
	if (error instanceof ProviderError || error instanceof KeyStoreError)
		throw new Error(`${error.code}: ${error.message}`, { cause: error });
	throw error;
}

/** A folder of this job in the data folder's private `tmp`; it is gone when `fn` has ended. */
export async function inWorkDir<T>(
	ctx: WorkerContext,
	prefix: string,
	fn: (dir: string) => Promise<T>,
): Promise<T> {
	const base = join(ctx.dataDir, "tmp");
	mkdirSync(base, { recursive: true, mode: 0o700 });
	const dir = mkdtempSync(join(base, prefix));
	try {
		return await fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** The worker owns the directory until the provider and result handling have finished. */
export function inProviderWorkDir<T>(
	ctx: WorkerContext,
	prefix: string,
	fn: (dir: string) => Promise<T>,
): Promise<T> {
	return inWorkDir(ctx, prefix, (dir) => fn(dir).catch(providerFailure));
}

/**
 * One item of a search source, put into `raw`: the daemon's recent search result as it was found, else looked up at the
 * source by id under the same license rule.
 */
export async function fetchSearchItem<Item, Fetched>(
	provider: {
		lookup(
			id: string,
			ctx: { readonly signal: AbortSignal },
		): Promise<Item | undefined>;
		fetch(item: Item, out: string, ctx: RunContext): Promise<Fetched>;
	},
	params: Readonly<Record<string, Json>>,
	ctx: WorkerContext,
	workDir: string,
	raw: string,
): Promise<{ item: Item; fetched: Fetched }> {
	const item =
		(params.item as unknown as Item | null) ??
		(await provider.lookup(String(params.id), { signal: ctx.signal }));
	if (!item)
		throw new Error(
			`not_found: ${String(params.provider)} has no item "${String(params.id)}" under an allowed license`,
		);
	const fetched = await provider.fetch(
		item,
		raw,
		providerRun(ctx, workDir, { scale: 0.9 }),
	);
	return { item, fetched };
}
