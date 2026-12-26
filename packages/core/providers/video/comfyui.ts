import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isLocalAddress } from "../api.ts";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { catalogModel } from "../discovery-metadata.ts";
import type {
	DiscoveredModel,
	DiscoveryContext,
	DiscoveryResult,
} from "../discovery-types.ts";
import { safeExternalText } from "../error-text.ts";
import { connectionText } from "../external.ts";
import { Provider, ProviderError, type RunContext } from "../provider.ts";
import { pause, readJson, saveMedia } from "./io.ts";
import type { VideoRequest, VideoResult } from "./types.ts";

type Workflow = {
	workflow: Record<
		string,
		{ class_type: string; inputs: Record<string, unknown> }
	>;
	prompt_node: string;
	prompt_input: string;
	output_node: string;
};
function workflowAt(path: string): Workflow {
	const file = join(path, "fishcut-workflow.json");
	if (statSync(file).size > 4 * 1024 * 1024)
		throw new Error("워크플로 파일은 4 MiB 이하여야 합니다");
	const data = JSON.parse(readFileSync(file, "utf8")) as Workflow;
	if (
		!data.workflow ||
		typeof data.workflow !== "object" ||
		Array.isArray(data.workflow) ||
		!Object.keys(data.workflow).length
	)
		throw new Error("API 형식 workflow가 필요합니다");
	for (const node of Object.values(data.workflow))
		if (
			!node ||
			typeof node.class_type !== "string" ||
			!node.inputs ||
			typeof node.inputs !== "object"
		)
			throw new Error("API 형식 노드가 필요합니다");
	if (
		typeof data.prompt_node !== "string" ||
		typeof data.prompt_input !== "string" ||
		typeof data.output_node !== "string" ||
		!data.workflow[data.output_node] ||
		typeof data.workflow[data.prompt_node]?.inputs[data.prompt_input] !==
			"string"
	)
		throw new Error("prompt_node, prompt_input, output_node를 확인하세요");
	return data;
}
/** What is wrong with a workflow folder; a file that cannot be read keeps the system's name for it, never its path. */
const workflowProblem = (error: unknown): string =>
	error instanceof Error && !("code" in error)
		? safeExternalText(error)
		: connectionText(
				"워크플로 폴더의 fishcut-workflow.json을 읽을 수 없습니다",
				error,
			);

/** Local ComfyUI Server API. A user-owned workflow defines the model and dimensions. */
export class ComfyUiProvider extends Provider {
	readonly id = "comfyui";
	readonly label = "ComfyUI";
	readonly runs = "local" as const;
	override readonly needsServer = true;
	readonly capabilities = [
		CAPABILITIES.imageGeneration,
		CAPABILITIES.videoGeneration,
	];
	readonly description =
		"ComfyUI와 내 워크플로 폴더로 이미지와 영상을 만듭니다.";
	constructor(
		private readonly options: {
			baseUrl?: string;
			fetch?: typeof fetch;
			pollMs?: number;
		} = {},
	) {
		super();
	}
	private get baseUrl() {
		const base = (
			this.options.baseUrl ??
			process.env.FISHCUT_COMFYUI_URL ??
			"http://127.0.0.1:8188"
		).replace(/\/+$/, "");
		if (
			!isLocalAddress(base) ||
			new URL(base).username ||
			new URL(base).password
		)
			throw new ProviderError(
				"bad_request",
				"ComfyUI 주소는 이 컴퓨터의 HTTP 주소여야 합니다",
			);
		return base;
	}
	override discoveryRevision() {
		return this.baseUrl;
	}
	override inspectModel(model: ModelEntry, path?: string): DiscoveredModel {
		const folder =
			path ??
			(typeof model.params.local_path === "string"
				? model.params.local_path
				: undefined);
		let reason: string | null = null;
		try {
			if (!folder)
				throw new Error(
					"fishcut-workflow.json이 있는 워크플로 폴더를 선택하세요",
				);
			workflowAt(folder);
		} catch (error) {
			reason = workflowProblem(error);
		}
		return {
			...catalogModel(model),
			source: "local",
			folder_configurable: true,
			supported: reason === null,
			availability: reason ? "missing" : "installed",
			reason,
			entry: {
				...model,
				params: { ...model.params, ...(folder ? { local_path: folder } : {}) },
			},
		};
	}
	private async request(
		path: string,
		signal?: AbortSignal,
		body?: unknown,
	): Promise<Response> {
		try {
			const res = await (this.options.fetch ?? fetch)(
				`${this.baseUrl}${path}`,
				{
					method: body ? "POST" : "GET",
					...(body
						? {
								headers: { "content-type": "application/json" },
								body: JSON.stringify(body),
							}
						: {}),
					signal: signal
						? AbortSignal.any([signal, AbortSignal.timeout(30000)])
						: AbortSignal.timeout(30000),
					redirect: "error",
				},
			);
			if (!res.ok)
				throw new ProviderError(
					"provider_failed",
					`ComfyUI HTTP ${res.status}`,
				);
			return res;
		} catch (error) {
			if (error instanceof ProviderError) throw error;
			throw new ProviderError(
				signal?.aborted ? "canceled" : "unreachable",
				connectionText(
					"ComfyUI 응답을 받지 못했습니다. 생성 요청은 자동 재시도하지 않습니다",
					error,
				),
			);
		}
	}
	override async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		await this.request("/system_stats", ctx.signal);
		return {
			connection: "connected",
			tools: "available",
			source: "local",
			models: ctx.models.map((m) =>
				this.inspectModel(m, ctx.config.model_paths[m.id]),
			),
		};
	}
	async generate(req: VideoRequest, ctx: RunContext): Promise<VideoResult> {
		if (!req.prompt.trim())
			throw new ProviderError("bad_request", "프롬프트가 비어 있습니다");
		const path = req.model.params.local_path;
		if (typeof path !== "string")
			throw new ProviderError(
				"model_missing",
				"먼저 ComfyUI 워크플로 폴더를 선택하세요",
			);
		let config: Workflow;
		try {
			config = workflowAt(path);
		} catch (error) {
			throw new ProviderError(
				"bad_request",
				`ComfyUI 워크플로 설정이 올바르지 않습니다: ${workflowProblem(error)}`,
			);
		}
		const nodes = (await readJson(
			await this.request("/object_info", ctx.signal),
		)) as Record<string, { api_node?: boolean }>;
		for (const node of Object.values(config.workflow)) {
			if (!nodes[node.class_type])
				throw new ProviderError(
					"model_missing",
					"워크플로에 필요한 ComfyUI 노드가 설치되어 있지 않습니다",
				);
			if (nodes[node.class_type]?.api_node)
				throw new ProviderError(
					"bad_request",
					"로컬 생성은 유료 API 노드가 포함된 워크플로를 지원하지 않습니다",
				);
		}
		const promptNode = config.workflow[config.prompt_node];
		if (!promptNode)
			throw new ProviderError("bad_request", "프롬프트 노드가 없습니다");
		promptNode.inputs[config.prompt_input] = req.prompt;
		const submitted = (await readJson(
			await this.request("/prompt", ctx.signal, { prompt: config.workflow }),
		)) as { prompt_id?: string };
		if (typeof submitted.prompt_id !== "string" || !submitted.prompt_id)
			throw new ProviderError("bad_result", "ComfyUI 작업 ID가 없습니다");
		ctx.notice?.(
			`ComfyUI prompt_id: ${submitted.prompt_id}. 취소해도 서비스의 생성 작업은 계속될 수 있습니다`,
		);
		const deadline = Date.now() + 30 * 60 * 1000;
		while (Date.now() < deadline) {
			const history = (await readJson(
				await this.request(
					`/history/${encodeURIComponent(submitted.prompt_id)}`,
					ctx.signal,
				),
			)) as Record<
				string,
				{
					status?: { status_str?: string; completed?: boolean };
					outputs?: Record<
						string,
						{
							images?: {
								filename?: unknown;
								subfolder?: unknown;
								type?: unknown;
							}[];
							videos?: {
								filename?: unknown;
								subfolder?: unknown;
								type?: unknown;
							}[];
							gifs?: {
								filename?: unknown;
								subfolder?: unknown;
								type?: unknown;
							}[];
						}
					>;
				}
			>;
			const item = history[submitted.prompt_id];
			if (item?.status?.status_str === "error")
				throw new ProviderError(
					"provider_failed",
					"ComfyUI 워크플로 실행이 실패했습니다",
				);
			const output = item?.outputs?.[config.output_node];
			const files =
				req.model.capability === CAPABILITIES.videoGeneration
					? (output?.videos ?? output?.gifs ?? output?.images)
					: output?.images;
			const file = Array.isArray(files) ? files[0] : undefined;
			if (file && typeof file.filename === "string") {
				const video = req.model.capability === CAPABILITIES.videoGeneration;
				if (
					!(video ? /\.(mp4|webm|mov)$/i : /\.(png|jpg|jpeg|webp)$/i).test(
						file.filename,
					)
				)
					throw new ProviderError(
						"bad_result",
						"워크플로 출력 형식이 선택한 이미지/영상 종류와 맞지 않습니다",
					);
				const query = new URLSearchParams({
					filename: file.filename,
					subfolder: typeof file.subfolder === "string" ? file.subfolder : "",
					type: typeof file.type === "string" ? file.type : "output",
				});
				const result = await saveMedia(
					await this.request(`/view?${query}`, ctx.signal),
					req.out,
				);
				ctx.progress?.(1);
				return result;
			}
			if (item?.status?.completed)
				throw new ProviderError(
					"bad_result",
					"완료한 워크플로의 지정 출력 노드에 미디어가 없습니다",
				);
			ctx.progress?.(0.2, "ComfyUI 생성 중");
			await pause(this.options.pollMs ?? 1000, ctx.signal);
		}
		throw new ProviderError(
			"timeout",
			"ComfyUI 생성 대기가 30분을 넘었습니다. 서비스의 작업은 계속될 수 있습니다",
		);
	}
}
