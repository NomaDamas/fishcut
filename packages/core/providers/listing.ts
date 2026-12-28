// The model list as a person sees it (the daemon's `GET /api/models`, the CLI's `models`, #304): each model with
// where it runs and whether it can be used now, each state on its own line of the list:
//   configured   a local model, or an API model whose key is present (a local provider that does not look at its own
//                files, or whose files the person sets up, is configured too; the job says so when it starts)
//   key_missing  an API model whose key is not in the keychain or the environment (the NAME is shown, never a value);
//                a provider that answers without a key (`keyRequired: false`) is configured without one. A keychain that
//                gives no answer counts here too (`keyLook`): the provider's row and the start of a job say so
//   missing      a local model that 모델 받기 can fetch and whose files are not all on this machine: a narration, a
//                시험 듣기, an AI 음성 or a 소리 분리 with it is refused before it starts (`requireModelFiles`,
//                apps/server/src/job-params.ts, #1666)
//   unsupported  no registered provider serves the model, or the provider does not implement its capability
// `last_success_at` is the time of the last finished job that used the model (kept by the daemon), null before.

import { ApiProvider } from "./api.ts";
import {
	type ModelEntry,
	type ModelState,
	type ModelSummary,
	modelSummary,
} from "./catalog.ts";
import { keyLook } from "./keys.ts";
import type { ProviderSet } from "./provider.ts";

export interface ModelListing extends ModelSummary {
	readonly runs: "local" | "api" | null;
	readonly provider: string;
	readonly state: ModelState;
	/** The key an API model needs, by name. */
	readonly key_name: string | null;
	readonly last_success_at: string | null;
}

export function modelState(set: ProviderSet, m: ModelEntry): ModelState {
	const p = set.registry.get(m.served_by);
	if (p?.implements(m.capability) !== true) return "unsupported";
	if (p instanceof ApiProvider)
		return p.keyRequired && !keyLook(() => p.keyPresent()).present
			? "key_missing"
			: "configured";
	// a folder the person named for a model (`params.local_path`) is theirs to fill: 모델 받기 fills the shared cache
	const fetchable = m.weights?.length && m.params.local_path === undefined;
	return fetchable && p.inspectModel(m).availability === "missing"
		? "missing"
		: "configured";
}

export function modelListing(
	set: ProviderSet,
	m: ModelEntry,
	lastSuccess: (modelId: string) => string | undefined,
): ModelListing {
	const p = set.registry.get(m.served_by);
	const state = modelState(set, m);
	return {
		...modelSummary(m),
		runs: state !== "unsupported" && p ? p.runs : null,
		provider: m.served_by,
		state,
		key_name: p instanceof ApiProvider ? p.keyName : null,
		last_success_at: lastSuccess(m.id) ?? null,
	};
}

export function listModels(
	set: ProviderSet,
	lastSuccess: (modelId: string) => string | undefined = () => undefined,
): ModelListing[] {
	return set.catalog.list().map((m) => modelListing(set, m, lastSuccess));
}
