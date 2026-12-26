// The chat models a server offers (#2590): asked for when the person adds a server or looks again, so that a server needs
// only its address and maybe a key. The key goes to the address the person gave and nowhere else: a redirect is an answer
// without a list. What the server says is read for model IDs only and never quoted.

import { programCliName } from "@fishcut/core/addons";
import { PI_AGENT_MAX_MODEL_LENGTH } from "@fishcut/core/agent";
import { systemCause } from "@fishcut/core/protocol/failure";
import { answerBytes } from "@fishcut/core/providers";
import { apiError } from "./errors.ts";
import type { ConnectionFetch } from "./pi-connection-fetch.ts";

const REQUEST_MS = 5_000;
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;
const MAX_FOUND_MODELS = 500;
const DEFAULT_CONTEXT = 128_000;
const MAX_OUTPUT = 16_384;

/** Models a conversation cannot use. The ID is all that most servers say about a model. */
const NOT_CHAT = /embed|rerank|whisper|moderation|(?<![a-z])tts(?![a-z])/i;

/** A model as Pi's models.json holds it. */
export interface FoundModel {
	id: string;
	name: string;
	input: ["text"];
	contextWindow: number;
	maxTokens: number;
}

/** What a server listed, and the address that had the list: the one the OpenAI APIs then use. */
export interface ServerModels {
	readonly baseUrl: string;
	readonly models: readonly FoundModel[];
}

/** Where a server may list its models, in the order asked, each with the address the OpenAI APIs then use. */
function places(address: string): { list: string; baseUrl: string }[] {
	const url = new URL(address);
	url.search = "";
	url.hash = "";
	const base = url.href.replace(/\/+$/, "");
	return [
		{ list: `${base}/models`, baseUrl: base },
		...(base.endsWith("/v1")
			? []
			: [{ list: `${base}/v1/models`, baseUrl: `${base}/v1` }]),
		// Ollama's own list
		{ list: `${url.origin}/api/tags`, baseUrl: `${url.origin}/v1` },
	];
}

function readModel(entry: unknown): FoundModel | undefined {
	if (typeof entry !== "object" || entry === null) return;
	const said = entry as Record<string, unknown>;
	const id = [said.id, said.model, said.name].find(
		(value) => typeof value === "string" && value.trim() !== "",
	);
	if (
		typeof id !== "string" ||
		id.length > PI_AGENT_MAX_MODEL_LENGTH ||
		/\p{Cc}/u.test(id) ||
		NOT_CHAT.test(id)
	)
		return;
	const contextWindow = [
		said.context_length,
		said.max_model_len,
		said.max_context_length,
	].find(
		(value): value is number =>
			typeof value === "number" &&
			Number.isInteger(value) &&
			value >= 1_000 &&
			value <= 10_000_000,
	);
	const window = contextWindow ?? DEFAULT_CONTEXT;
	return {
		id,
		name: id,
		input: ["text"],
		contextWindow: window,
		maxTokens: Math.min(MAX_OUTPUT, Math.floor(window / 2)),
	};
}

/** The chat models of `{data:[{id}]}` or `{models:[{name|model|id}]}`; undefined for an answer that is no list. */
function readList(answer: unknown): FoundModel[] | undefined {
	const said = (answer ?? {}) as { data?: unknown; models?: unknown };
	const lists = [said.data, said.models].filter((list) => Array.isArray(list));
	for (const list of lists) {
		const found = new Map<string, FoundModel>();
		for (const entry of list) {
			const model = readModel(entry);
			if (model && !found.has(model.id)) found.set(model.id, model);
			if (found.size === MAX_FOUND_MODELS) break;
		}
		if (found.size) return [...found.values()];
	}
	return lists.length ? [] : undefined;
}

async function readAnswer(
	response: Response,
	signal: AbortSignal,
): Promise<FoundModel[] | undefined> {
	if (!response.ok) {
		await response.body?.cancel();
		return;
	}
	const bytes = await answerBytes(response, signal, MAX_ANSWER_BYTES, {
		code: "bad_result",
		large: "the model list is too large",
		lost: () => "the model list did not arrive whole",
	});
	return readList(JSON.parse(bytes.toString("utf8")));
}

/**
 * Asks a server for its models, 5 seconds a request, and stops at the first list with a chat model. The answer names
 * the address that had it. Throws a 422 that a person can act on when there is none.
 */
export async function findServerModels(
	server: { baseUrl: string; apiKey?: string },
	request: ConnectionFetch,
): Promise<ServerModels> {
	let empty = false;
	let refused = false;
	let answered = false;
	let unheard: unknown;
	for (const { list, baseUrl } of places(server.baseUrl)) {
		const signal = AbortSignal.timeout(REQUEST_MS);
		let response: Response;
		try {
			response = await request(list, {
				headers: {
					accept: "application/json",
					...(server.apiKey
						? { authorization: `Bearer ${server.apiKey}` }
						: {}),
				},
				redirect: "manual",
				signal,
			});
		} catch (error) {
			unheard = error;
			continue;
		}
		answered = true;
		refused ||= response.status === 401 || response.status === 403;
		// an answer that is no list (a web page, a cut or too large one) is only not the place to ask
		const models = await readAnswer(response, signal).catch(() => undefined);
		if (models?.length) return { baseUrl, models };
		empty ||= models !== undefined;
	}
	// a server that asks for a key on every address may still have shown an empty list on one
	if (refused && !empty)
		throw apiError(
			422,
			"agent_provider_key_refused",
			server.apiKey
				? "서버가 API 키를 받아들이지 않았습니다. 키를 확인해 주세요."
				: "이 서버는 API 키가 필요합니다. 키를 넣고 다시 시도하세요.",
		);
	if (answered)
		throw apiError(
			422,
			"agent_provider_no_models",
			`서버는 응답했지만 대화에 쓸 모델을 찾지 못했습니다. 주소와 서버의 모델을 확인해 주세요. 목록을 주지 않는 서버는 터미널에서 \`${programCliName()} agent providers register\`에 모델 ID를 적어 등록합니다.`,
		);
	const cause = systemCause(unheard);
	throw apiError(
		422,
		"agent_provider_unreachable",
		`서버에 연결하지 못했습니다${cause ? `(${cause})` : ""}. 주소가 맞는지, 서버가 켜져 있는지 확인해 주세요.`,
	);
}
