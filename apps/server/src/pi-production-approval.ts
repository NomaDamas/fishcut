import {
	PI_AGENT_MAX_MODEL_LENGTH,
	PI_PRODUCTION_OPERATION_LABELS,
	type PiProductionApproval,
	type PiProductionOperation,
} from "@fishcut/core/agent";

import {
	ApiProvider,
	CAPABILITIES,
	isKnownJobCost,
	type ProviderSet,
} from "@fishcut/core/providers";
import { generationCost, maxCostParam } from "./paid-cost.ts";

import type { ProductionApprovalRequest } from "./pi-production-cli.ts";

interface Pending {
	readonly approval: Readonly<PiProductionApproval>;
	readonly settle: (approved: boolean) => void;
}

/** An approval resumes only the awaiting invocation. A new daemon starts with no approvals. */
export class PiProductionApprovals {
	readonly #requests = new Map<string, Pending>();

	constructor(private readonly providers?: () => ProviderSet | undefined) {}

	/** Whether this provider's calls cost money. */
	bills(provider: string): boolean {
		const served = this.providers?.()?.registry.get(provider);
		return served instanceof ApiProvider && served.paid;
	}

	request(
		projectId: string,
		{ model, operation, max_cost_usd }: ProductionApprovalRequest,
		signal?: AbortSignal,
	): Promise<boolean> {
		if (
			signal?.aborted ||
			this.#requests.has(projectId) ||
			typeof operation !== "string" ||
			!Object.hasOwn(PI_PRODUCTION_OPERATION_LABELS, operation) ||
			typeof model !== "string" ||
			model.length > PI_AGENT_MAX_MODEL_LENGTH ||
			!/^\w[\w./:@+-]*$/.test(model) ||
			model.includes("..") ||
			model.includes("://")
		)
			return Promise.resolve(false);
		const details: Pick<
			PiProductionApproval,
			"provider" | "estimated_usd" | "max_cost_usd"
		> = {};
		if (operation === "image.generate" || operation === "video.generate") {
			const max = maxCostParam(
				max_cost_usd === undefined ? {} : { max_cost_usd },
			);
			if (max !== undefined) details.max_cost_usd = max;
			const set = this.providers?.();
			if (set) {
				const entry = set.catalog.get(model);
				const image = operation === "image.generate";
				if (
					!entry ||
					entry.capability !==
						(image
							? CAPABILITIES.imageGeneration
							: CAPABILITIES.videoGeneration)
				)
					return Promise.resolve(false);
				details.provider = entry.served_by;
				const cost = generationCost(set, entry, image ? "image" : "video");
				if (cost && isKnownJobCost(cost)) details.estimated_usd = cost.usd;
			}
		}
		const approval = Object.freeze({
			id: crypto.randomUUID(),
			model,
			operation: operation as PiProductionOperation,
			...details,
		});
		return new Promise((resolve) => {
			const abort = () => void this.resolve(projectId, approval.id, false);
			this.#requests.set(projectId, {
				approval,
				settle(approved) {
					signal?.removeEventListener("abort", abort);
					resolve(approved);
				},
			});
			signal?.addEventListener("abort", abort, { once: true });
			if (signal?.aborted) abort();
		});
	}

	pending(projectId: string): PiProductionApproval | undefined {
		const request = this.#requests.get(projectId);
		return request ? { ...request.approval } : undefined;
	}

	/** True means this response was accepted, for either approval or decline. */
	resolve(projectId: string, id: string, approved: boolean): boolean {
		const request = this.#requests.get(projectId);
		if (!request || request.approval.id !== id || typeof approved !== "boolean")
			return false;
		this.#requests.delete(projectId);
		request.settle(approved);
		return true;
	}

	cancel(projectId: string): void {
		const request = this.#requests.get(projectId);
		if (request) this.resolve(projectId, request.approval.id, false);
	}
}
