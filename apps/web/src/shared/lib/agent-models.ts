import type { PiAgentCatalog } from "@fishcut/core/agent";

const changed = "fishcut.agent-models-changed";

/** Notify other windows only after the daemon has accepted a new preference. */
export function notifyAgentModelsChanged() {
	window.dispatchEvent(new Event(changed));
	try {
		localStorage.setItem(
			changed,
			String(crypto.getRandomValues(new Uint32Array(1))[0]),
		);
	} catch {
		/* A window without storage still refreshes on focus. */
	}
}
export function onAgentModelsChanged(refresh: () => void) {
	const storage = (event: StorageEvent) => {
		if (event.key === changed) refresh();
	};
	window.addEventListener(changed, refresh);
	window.addEventListener("storage", storage);
	return () => {
		window.removeEventListener(changed, refresh);
		window.removeEventListener("storage", storage);
	};
}

export function groupAgentModels(models: PiAgentCatalog["models"], query = "") {
	const groups = new Map<string, PiAgentCatalog["models"]>();
	const filter = query.trim().toLocaleLowerCase();
	for (const model of models) {
		if (
			filter &&
			!`${model.id} ${model.label}`.toLocaleLowerCase().includes(filter)
		)
			continue;
		const provider = model.id.split("/")[0] || model.id;
		const group = groups.get(provider);
		if (group) group.push(model);
		else groups.set(provider, [model]);
	}
	return groups;
}
