// Which providers the AI tools list, and which one they pick first (#1231). Pure, read from the daemon's discovery
// rows and the model list (cheap evidence only: a key is present, a model folder is valid, a local server answered
// once); nothing here calls a service. The rules:
//   - A local provider that needs a server the person starts (ComfyUI, `needs_server`) is listed only while its server
//     answers or one of its models has a valid folder. Settings > 모델과 연결 always lists it (it does not use this).
//   - The provider the person chose is always listed, ready or not, and is never replaced (#1178: no automatic switch).
//   - With no choice yet, the first ready provider in list order (클라우드, then 이 기기) is picked once.
import type { ProviderDiscovery } from "@fishcut/core/providers";
import type { ModelSummary } from "@/shared/api";
import { errorMessage } from "@/shared/lib/error-message.ts";

type Row = Pick<
	ProviderDiscovery,
	"id" | "runs" | "capabilities" | "connection" | "tools" | "models"
> & { needs_server?: boolean };
type Catalog = readonly Pick<ModelSummary, "provider" | "state">[];

/** A model of the capability whose files or workflow folder are valid on this machine. */
const installed = (p: Row, capability: string): boolean =>
	p.models.some(
		(m) =>
			m.capability === capability &&
			m.supported &&
			m.availability === "installed",
	);

/** Whether `p` can generate with this capability now, as far as cheap checks tell. */
export function providerReady(
	p: Row,
	capability: string,
	catalog: Catalog = [],
): boolean {
	if (!p.capabilities.includes(capability)) return false;
	if (p.runs === "api") {
		// a key the service refused, or a service that did not answer, is not ready (a missing key is not either)
		if (["rejected", "unreachable", "key_missing"].includes(p.connection))
			return false;
		return (
			p.connection === "connected" ||
			catalog.some((m) => m.provider === p.id && m.state === "configured")
		);
	}
	if (p.tools === "missing") return false;
	if (p.needs_server && p.connection !== "connected") return false;
	return installed(p, capability);
}

/** Whether `p` belongs in the AI tool's list: a server-type provider only when it answers or has a folder. */
export function providerListed(
	p: Row,
	capability: string,
	chosenId = "",
): boolean {
	if (!p.capabilities.includes(capability)) return false;
	if (p.id === chosenId) return true;
	if (!p.needs_server) return true;
	return p.connection === "connected" || installed(p, capability);
}

/** The listed providers in the order the select shows them: 클라우드 first, then 이 기기. */
export function listedProviders<T extends Row>(
	rows: readonly T[],
	capability: string,
	chosenId = "",
): T[] {
	const listed = rows.filter((p) => providerListed(p, capability, chosenId));
	return [
		...listed.filter((p) => p.runs === "api"),
		...listed.filter((p) => p.runs === "local"),
	];
}

/** The provider to select when the person has not chosen: the first ready one, or "" when none is. */
export function firstReadyProvider(
	rows: readonly Row[],
	capability: string,
	catalog: Catalog = [],
): string {
	return (
		listedProviders(rows, capability).find((p) =>
			providerReady(p, capability, catalog),
		)?.id ?? ""
	);
}

/**
 * Server-type providers to ask: those not known to answer yet (first open), or every one (`again`, when the window
 * gets the focus back or the settings close: a server started or stopped meanwhile shows without a reload).
 */
export function serversToProbe(
	rows: readonly Row[],
	capability: string,
	again = false,
): string[] {
	return rows
		.filter(
			(p) =>
				p.needs_server &&
				p.capabilities.includes(capability) &&
				(again || p.connection !== "connected"),
		)
		.map((p) => p.id);
}

/** A provider's row when asking it again failed: the last list stays, with why it could not be asked. */
export function probeFailed(
	row: ProviderDiscovery,
	error: unknown,
): ProviderDiscovery {
	return {
		...row,
		error: {
			code: "provider_not_asked",
			message: `공급자 상태를 확인하지 못했습니다. ${errorMessage(error)}`,
		},
	};
}
