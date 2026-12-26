import {
	ApiProvider,
	type ApiProviderOptions,
	isLocalAddress,
} from "../api.ts";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import type { DiscoveredModel, ProviderOption } from "../discovery-types.ts";
import { scrubSecrets } from "../keys.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import { pause, readJson, saveMedia } from "./io.ts";
import type { VideoGeneration, VideoRequest, VideoResult } from "./types.ts";

export class FalVideoProvider extends ApiProvider implements VideoGeneration {
	readonly id = "fal-video";
	readonly label = "fal";
	readonly description = "fal 클라우드에서 영상을 만듭니다. 유료입니다.";
	readonly capabilities = [CAPABILITIES.videoGeneration];
	readonly keyName = "FAL_KEY";
	readonly paid = true;
	protected override readonly defaultBaseUrl = "https://queue.fal.run";
	constructor(
		private readonly options: ApiProviderOptions & { pollMs?: number } = {},
	) {
		super(options);
	}
	override inspectModel(model: ModelEntry, path?: string): DiscoveredModel {
		const base = super.inspectModel(model, path);
		const choices = model.params.generation_options as
			| Record<string, string[]>
			| undefined;
		const options: ProviderOption[] = Object.entries(choices ?? {}).map(
			([id, values]) => ({
				id,
				label: id,
				type: "enum",
				executable: true,
				values: values.map((id) => ({ id, label: id })),
			}),
		);
		return { ...base, options };
	}
	private safeUrl(value: unknown, authenticated: boolean): string {
		if (typeof value !== "string")
			throw new ProviderError("bad_result", "fal 응답에 주소가 없습니다");
		let url: URL;
		try {
			url = new URL(value);
		} catch {
			throw new ProviderError(
				"bad_result",
				"fal 응답 주소가 올바르지 않습니다",
			);
		}
		const base = new URL(this.baseUrl);
		const local = isLocalAddress(url.href) && url.origin === base.origin;
		const cdn =
			url.hostname === "fal.media" ||
			url.hostname.endsWith(".fal.media") ||
			(url.hostname === "storage.googleapis.com" &&
				url.pathname.startsWith("/falserverless/"));
		if (
			url.username ||
			url.password ||
			(this.metadataFakeOnly && !local) ||
			(authenticated
				? url.origin !== base.origin
				: !(local || (url.protocol === "https:" && cdn)))
		)
			throw new ProviderError(
				"bad_result",
				"fal 응답의 허용되지 않은 주소를 거절했습니다",
			);
		return url.href;
	}
	private async read(
		url: unknown,
		ctx: RunContext,
		authenticated: boolean,
	): Promise<Response> {
		const target = this.safeUrl(url, authenticated);
		try {
			const res = await (this.options.fetch ?? fetch)(target, {
				headers: authenticated ? { authorization: `Key ${this.key(ctx)}` } : {},
				signal: ctx.signal
					? AbortSignal.any([ctx.signal, AbortSignal.timeout(60000)])
					: AbortSignal.timeout(60000),
				redirect: "error",
			});
			if (!res.ok)
				throw new ProviderError(
					"provider_failed",
					`fal 결과 조회 실패 (HTTP ${res.status}). 제출한 작업은 다시 생성하지 않습니다`,
				);
			return res;
		} catch (error) {
			if (error instanceof ProviderError) throw error;
			throw new ProviderError(
				ctx.signal?.aborted ? "canceled" : "unreachable",
				"fal 결과를 읽을 수 없습니다. 제출한 작업은 계속되거나 과금될 수 있습니다",
			);
		}
	}
	async generate(req: VideoRequest, ctx: RunContext): Promise<VideoResult> {
		const model = req.model.params.api_model;
		if (
			typeof model !== "string" ||
			!/^[a-z0-9_-]+\/[a-z0-9_./-]+$/i.test(model) ||
			model.includes("..")
		)
			throw new ProviderError("bad_request", "fal 모델 ID가 올바르지 않습니다");
		if (!req.prompt.trim() || req.prompt.length > 5000)
			throw new ProviderError("bad_request", "프롬프트는 1~5000자여야 합니다");
		const choices = req.model.params.generation_options as
			| Record<string, string[]>
			| undefined;
		const selected = req.model.params.discovery_options as
			| Record<string, unknown>
			| undefined;
		const params: Record<string, unknown> = {
			...((req.model.params.generation_defaults as Record<string, unknown>) ??
				{}),
		};
		for (const [id, value] of Object.entries(selected ?? {})) {
			if (typeof value !== "string" || !choices?.[id]?.includes(value))
				throw new ProviderError(
					"bad_request",
					`지원하지 않는 영상 옵션: ${id}`,
				);
			params[id] = id === "duration" ? Number(value) : value;
		}
		const submitted = (await readJson(
			await this.send(
				`/${model}`,
				{
					...ctx,
					signal: ctx.signal
						? AbortSignal.any([ctx.signal, AbortSignal.timeout(60000)])
						: AbortSignal.timeout(60000),
				},
				(key) => ({
					headers: {
						authorization: `Key ${key}`,
						"content-type": "application/json",
						"X-Fal-No-Retry": "1",
					},
					body: JSON.stringify({ ...params, prompt: req.prompt }),
				}),
			),
		)) as {
			request_id?: unknown;
			status_url?: unknown;
			response_url?: unknown;
		};
		const statusUrl = this.safeUrl(submitted.status_url, true);
		const resultUrl = this.safeUrl(submitted.response_url, true);
		if (
			typeof submitted.request_id !== "string" ||
			!/^[a-zA-Z0-9_-]{1,128}$/.test(submitted.request_id)
		)
			throw new ProviderError("bad_result", "fal 작업 ID가 올바르지 않습니다");
		ctx.notice?.(
			scrubSecrets(
				`fal request_id: ${submitted.request_id}. 취소해도 공급자 작업과 과금은 계속될 수 있습니다`,
				[this.key(ctx)],
			),
		);
		const deadline = Date.now() + 30 * 60 * 1000;
		while (Date.now() < deadline) {
			const status = (await readJson(
				await this.read(statusUrl, ctx, true),
			)) as {
				status?: string;
			};
			if (status.status === "COMPLETED") {
				const result = (await readJson(
					await this.read(resultUrl, ctx, true),
				)) as { video?: { url?: unknown } };
				const file = await saveMedia(
					await this.read(result.video?.url, ctx, false),
					req.out,
				);
				ctx.progress?.(1);
				return file;
			}
			if (!["IN_QUEUE", "IN_PROGRESS"].includes(status.status ?? ""))
				throw new ProviderError(
					"bad_result",
					"fal 작업 상태가 올바르지 않습니다",
				);
			ctx.progress?.(
				status.status === "IN_QUEUE" ? 0.1 : 0.4,
				"fal 영상 생성 중",
			);
			await pause(this.options.pollMs ?? 3000, ctx.signal);
		}
		throw new ProviderError(
			"timeout",
			"fal 결과 대기가 30분을 넘었습니다. 공급자 작업과 과금은 계속될 수 있습니다",
		);
	}
}
