// OpenRouter image generation (capability image_generation). POST {base}/api/v1/images with `Authorization: Bearer`,
// body {model, prompt}; the answer is {data: [{b64_json}]} and the first image is written to the requested file.
// Request shape from https://openrouter.ai/docs (2026-11); not yet run against the live service (a real paid call
// waits for the person's request).
import { writeFileSync } from "node:fs";
import { ApiProvider } from "../api.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { object, rows } from "../discovery-metadata.ts";
import type { DiscoveryContext, DiscoveryResult } from "../discovery-types.ts";
import { answerJson } from "../external.ts";
import type {
	ImageGeneration,
	ImageRequest,
	ImageResult,
} from "../image/types.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import { imageOptions, remoteModel } from "./discovery.ts";

export class OpenRouterProvider extends ApiProvider implements ImageGeneration {
	readonly id = "openrouter";
	readonly label = "OpenRouter";
	readonly description = "OpenRouter의 유료 서비스로 이미지를 만듭니다.";
	readonly capabilities = [CAPABILITIES.imageGeneration];
	readonly keyName = "OPENROUTER_API_KEY";
	readonly paid = true;
	protected override readonly defaultBaseUrl = "https://openrouter.ai";

	override async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		const base = ctx.models[0];
		if (!base) return super.discover(ctx);
		const data = object(
			await this.metadata(
				"/api/v1/images/models",
				ctx.signal,
				"Authorization",
				"Bearer ",
			),
		);
		return {
			connection: "connected",
			tools: "unknown",
			source: "live",
			models: rows(data.data).map((m) =>
				remoteModel(
					base,
					m.id,
					m.name,
					imageOptions(m.supported_parameters),
					base.languages,
					ctx.models,
				),
			),
		};
	}

	async generate(req: ImageRequest, ctx: RunContext): Promise<ImageResult> {
		const model = this.apiModel(req);
		if (req.prompt.trim() === "")
			throw new ProviderError("bad_request", "the prompt is empty");
		ctx.progress?.(0.1, "openrouter");
		const res = await this.send("/api/v1/images", ctx, (key) => ({
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${key}`,
			},
			body: JSON.stringify({
				model,
				prompt: req.prompt,
				...((req.model.params.discovery_options as Record<string, unknown>) ??
					{}),
			}),
		}));
		const answer = (await answerJson(res, "bad_result", {
			bad: "openrouter answered with something that is not JSON (the call may have been billed, so it is not repeated)",
			lost: "the connection to openrouter ended before its whole answer arrived (the call may have been billed, so it is not repeated)",
		})) as { data?: { b64_json?: unknown }[] } | null;
		const b64 = answer?.data?.[0]?.b64_json;
		if (typeof b64 !== "string" || b64 === "")
			throw new ProviderError(
				"bad_result",
				"openrouter answered without an image (the call may have been billed, so it is not repeated)",
			);
		const bytes = Buffer.from(b64, "base64");
		writeFileSync(req.out, bytes);
		ctx.progress?.(1);
		return { path: req.out, bytes: bytes.byteLength };
	}
}
