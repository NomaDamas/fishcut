import type { SolidRasterPlan } from "@fishcut/core/compositor";
import type {
	RenderFrameKey,
	RenderWorkerResponse,
	RustRenderWorker,
} from "./render-engine.ts";

export interface RenderCacheRequest {
	op: "reserve" | "publish" | "cancel" | "render_solid";
	key?: RenderFrameKey;
	payload?: string;
	raster_plan?: SolidRasterPlan;
}

export interface RenderCacheAnswer {
	enabled: boolean;
	status: string;
	cache_hit: boolean;
	payload: string | null;
}

/** JSON boundary for browser preview. The worker protocol remains length-prefixed and stays daemon-owned. */
export async function renderCacheRequest(
	worker: RustRenderWorker | undefined,
	request: RenderCacheRequest,
): Promise<RenderCacheAnswer> {
	if (!worker)
		return {
			enabled: false,
			status: "disabled",
			cache_hit: false,
			payload: null,
		};
	const payload = request.payload
		? decodeBase64(request.payload)
		: new Uint8Array();
	let result: RenderWorkerResponse;
	if (request.op === "reserve" && request.key)
		result = await worker.reserve(request.key);
	else if (request.op === "publish")
		if (request.key) result = await worker.publish(request.key, payload);
		else throw new Error("publish requires key");
	else if (request.op === "cancel")
		if (request.key) result = await worker.cancel(request.key);
		else throw new Error("cancel requires key");
	else if (request.raster_plan)
		result = await worker.renderSolid(request.raster_plan);
	else throw new Error("render_solid requires raster_plan");
	return {
		enabled: true,
		status: result.status,
		cache_hit: result.cache_hit,
		payload: result.payload
			? Buffer.from(result.payload).toString("base64")
			: null,
	};
}

function decodeBase64(value: string): Uint8Array {
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1)
		throw new Error("render cache payload is not valid base64");
	return Uint8Array.from(Buffer.from(value, "base64"));
}
