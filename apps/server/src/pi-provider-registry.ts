import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { PI_AGENT_MAX_MODEL_LENGTH } from "@fishcut/core/agent";
import { apiError, badParams } from "./errors.ts";
import type { ServerModels } from "./pi-server-models.ts";
import { atomicWriteFile } from "./storage.ts";

const PROVIDER_ID = /^[a-z][a-z0-9_-]{1,63}$/u;
const API_NAME = /^[a-z0-9][a-z0-9-]{1,63}$/u;
const MAX_URL_LENGTH = 2048;
const MAX_NAME_LENGTH = 128;
const MAX_MODELS = 64;
const MAX_CONFIG_BYTES = 1_000_000;
/**
 * The key models.json holds for a server without one: Pi treats a server without a key as not connected. A key in
 * auth.json wins over it.
 */
export const NO_KEY = "not-needed";
/** The APIs whose address is where the server lists its models. Anthropic's, for one, adds `/v1/messages` to its own. */
const LISTED_APIS: ReadonlySet<unknown> = new Set([
	"openai-completions",
	"openai-responses",
]);
/** A key that Pi does not send as it is typed: a leading `!command`, `$NAME`, `${NAME}`, or the escapes `$$` and `$!`. */
const EXPANDED_KEY = /^!|\$(?:[$!A-Za-z_]|\{[A-Za-z_][A-Za-z0-9_]*\})/;

type JsonObject = Record<string, unknown>;

/** The only fields Fishcut accepts from its local provider form. */
export interface PiProviderRegistrationInput {
	id?: unknown;
	name?: unknown;
	base_url?: unknown;
	api?: unknown;
	api_key?: unknown;
	clear_api_key?: unknown;
	auth_header?: unknown;
	models?: unknown;
	/** Ask the server for its models instead of naming them: `base_url`, or the stored address to look again. */
	discover_models?: unknown;
}

export interface PiProviderRegistration {
	id: string;
	name?: string;
	baseUrl?: string;
	api?: string;
	authHeader?: boolean;
	models?: JsonObject[];
	discoverModels?: true;
	/** What the server listed (pi-server-models.ts), in place of `models`. */
	found?: ServerModels;
	/** The server has no key, neither here nor stored: models.json gets `NO_KEY`. */
	keyless?: true;
	apiKey?: string;
	clearApiKey: boolean;
}

const isObject = (value: unknown): value is JsonObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The JSON in what Pi accepts as models.json: without a byte order mark, comments and a comma after a last item. */
function plainJson(text: string): string {
	let output = "";
	let quote = false;
	let escaped = false;
	let lineComment = false;
	let blockComment = false;
	for (let i = text.startsWith("\uFEFF") ? 1 : 0; i < text.length; i++) {
		const char = text[i];
		const next = text[i + 1];
		if (lineComment) {
			if (char === "\n") {
				lineComment = false;
				output += char;
			} else output += " ";
			continue;
		}
		if (blockComment) {
			if (char === "*" && next === "/") {
				blockComment = false;
				output += "  ";
				i++;
			} else output += char === "\n" ? "\n" : " ";
			continue;
		}
		if (quote) {
			output += char;
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') quote = false;
			continue;
		}
		if (char === '"') {
			quote = true;
			output += char;
		} else if (char === "/" && next === "/") {
			lineComment = true;
			output += "  ";
			i++;
		} else if (char === "/" && next === "*") {
			blockComment = true;
			output += "  ";
			i++;
		} else output += char;
	}
	return output.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (part) =>
		part === "," ? "" : part,
	);
}

function stringField(
	value: unknown,
	name: string,
	max: number,
): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string" || !value.trim() || value.length > max)
		throw badParams(`${name}을 확인해 주세요.`);
	return value.trim();
}

function modelField(value: unknown, name: string): JsonObject {
	if (!isObject(value)) throw badParams(`${name}은 객체여야 합니다.`);
	const id = stringField(value.id, `${name}.id`, PI_AGENT_MAX_MODEL_LENGTH);
	if (!id) throw badParams(`${name}.id가 필요합니다.`);
	const model: JsonObject = { id };
	const nameValue = stringField(value.name, `${name}.name`, MAX_NAME_LENGTH);
	if (nameValue) model.name = nameValue;
	const api = stringField(value.api, `${name}.api`, 64);
	if (api) {
		if (!API_NAME.test(api)) throw badParams(`${name}.api를 확인해 주세요.`);
		model.api = api;
	}
	for (const [input, output] of [
		["reasoning", "reasoning"],
		["context_window", "contextWindow"],
		["max_tokens", "maxTokens"],
	] as const) {
		if (value[input] === undefined) continue;
		if (input === "reasoning") {
			if (typeof value[input] !== "boolean")
				throw badParams(`${name}.${input}을 확인해 주세요.`);
			model[output] = value[input];
		} else {
			if (
				typeof value[input] !== "number" ||
				!Number.isFinite(value[input]) ||
				value[input] <= 0 ||
				value[input] > 10_000_000
			)
				throw badParams(`${name}.${input}을 확인해 주세요.`);
			model[output] = value[input];
		}
	}
	if (Array.isArray(value.input)) {
		if (
			value.input.length === 0 ||
			!value.input.every((item) => item === "text" || item === "image")
		)
			throw badParams(`${name}.input을 확인해 주세요.`);
		model.input = [...new Set(value.input)];
	}
	if (value.prompt_cache !== undefined) {
		if (!isObject(value.prompt_cache))
			throw badParams(`${name}.prompt_cache를 확인해 주세요.`);
		const promptCache: JsonObject = {};
		for (const key of ["short", "long"] as const) {
			const item = value.prompt_cache[key];
			if (item === undefined) continue;
			if (typeof item !== "number" || !Number.isFinite(item) || item < 0)
				throw badParams(`${name}.prompt_cache.${key}를 확인해 주세요.`);
			promptCache[key] = item;
		}
		model.promptCache = promptCache;
	}
	if (value.compat !== undefined) {
		if (!isObject(value.compat))
			throw badParams(`${name}.compat를 확인해 주세요.`);
		model.compat = value.compat;
	}
	return model;
}

export function parsePiProviderRegistration(
	input: PiProviderRegistrationInput,
	pathId?: string,
): PiProviderRegistration {
	const id = stringField(input.id ?? pathId, "공급자 ID", 64);
	if (!id || !PROVIDER_ID.test(id))
		throw badParams(
			"공급자 ID는 영문 소문자로 시작하는 2-64자의 값이어야 합니다.",
		);
	const name = stringField(input.name, "공급자 이름", MAX_NAME_LENGTH);
	const baseUrl = stringField(input.base_url, "base_url", MAX_URL_LENGTH);
	if (baseUrl) {
		let parsed: URL;
		try {
			parsed = new URL(baseUrl);
		} catch {
			throw badParams("base_url은 URL이어야 합니다.");
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
			throw badParams("base_url은 HTTP 또는 HTTPS URL이어야 합니다.");
	}
	const api = stringField(input.api, "api", 64);
	if (api && !API_NAME.test(api)) throw badParams("api를 확인해 주세요.");
	const apiKey = stringField(input.api_key, "api_key", 8192);
	if (input.api_key !== undefined && input.api_key !== null && !apiKey)
		throw badParams("api_key를 확인해 주세요.");
	if (
		input.clear_api_key !== undefined &&
		typeof input.clear_api_key !== "boolean"
	)
		throw badParams("clear_api_key를 확인해 주세요.");
	if (apiKey && input.clear_api_key === true)
		throw badParams("api_key와 clear_api_key를 동시에 지정할 수 없습니다.");
	if (input.auth_header !== undefined && typeof input.auth_header !== "boolean")
		throw badParams("auth_header를 확인해 주세요.");
	if (
		input.discover_models !== undefined &&
		typeof input.discover_models !== "boolean"
	)
		throw badParams("discover_models를 확인해 주세요.");
	const discoverModels = input.discover_models === true;
	if (discoverModels && input.models !== undefined)
		throw badParams("discover_models와 models를 동시에 지정할 수 없습니다.");
	if (discoverModels && apiKey && EXPANDED_KEY.test(apiKey))
		throw badParams(
			"명령(!)이나 환경변수($)로 읽는 API 키로는 모델을 찾지 않습니다. discover_models 대신 models에 모델을 지정하세요.",
		);
	let models: JsonObject[] | undefined;
	if (input.models !== undefined) {
		if (!Array.isArray(input.models) || input.models.length > MAX_MODELS)
			throw badParams(`models는 최대 ${MAX_MODELS}개까지 지정할 수 있습니다.`);
		models = input.models.map((value, index) =>
			modelField(value, `models[${index}]`),
		);
		const ids = new Set<string>();
		for (const model of models) {
			const id = String(model.id);
			if (ids.has(id)) throw badParams("models에 중복된 ID가 있습니다.");
			ids.add(id);
		}
	}
	return {
		id,
		...(name ? { name } : {}),
		...(baseUrl ? { baseUrl } : {}),
		...(api ? { api } : {}),
		...(input.auth_header !== undefined
			? { authHeader: input.auth_header as boolean }
			: {}),
		...(models ? { models } : {}),
		...(discoverModels ? { discoverModels } : {}),
		...(apiKey ? { apiKey } : {}),
		clearApiKey: input.clear_api_key === true,
	};
}

function readConfig(path: string): {
	config: JsonObject;
	bytes?: string;
} {
	if (!existsSync(path)) return { config: { providers: {} } };
	const bytes = readFileSync(path, "utf8");
	if (Buffer.byteLength(bytes) > MAX_CONFIG_BYTES)
		throw apiError(
			422,
			"agent_provider_config_invalid",
			"Pi models.json이 너무 큽니다.",
		);
	let parsed: unknown;
	try {
		parsed = JSON.parse(plainJson(bytes));
	} catch {
		throw apiError(
			422,
			"agent_provider_config_invalid",
			"Pi models.json의 형식이 올바르지 않습니다.",
		);
	}
	if (!isObject(parsed) || !isObject(parsed.providers))
		throw apiError(
			422,
			"agent_provider_config_invalid",
			"Pi models.json의 providers 형식이 올바르지 않습니다.",
		);
	return { config: parsed, bytes };
}

/** What models.json says about each provider; undefined when it cannot be read here, though Pi may still read it. */
export function piProviderEntries(modelsPath: string): JsonObject | undefined {
	try {
		return readConfig(modelsPath).config.providers as JsonObject;
	} catch {
		return undefined;
	}
}

/** Whether an entry of models.json lists this model itself: one the person added to a provider. */
export function addsModel(entry: unknown, id: string): boolean {
	const { models } = Object(entry) as { models?: unknown };
	return (
		Array.isArray(models) && models.some((model) => Object(model).id === id)
	);
}

export interface PiProviderConfigMutation {
	path: string;
	previousBytes?: string;
	changed: boolean;
}

export interface PiAuthMutation {
	path: string;
	previousBytes?: string;
	changed: boolean;
	/** The credential that is gone. A secret: only for the request that ends it at its service (pi-sign-out.ts). */
	removed?: unknown;
}

function readAuth(path: string): { auth: JsonObject; previousBytes?: string } {
	if (!existsSync(path)) return { auth: {} };
	const previousBytes = readFileSync(path, "utf8");
	if (Buffer.byteLength(previousBytes) > MAX_CONFIG_BYTES)
		throw apiError(
			422,
			"agent_provider_auth_invalid",
			"Pi auth.json이 너무 큽니다.",
		);
	let parsed: unknown;
	try {
		parsed = JSON.parse(previousBytes);
	} catch {
		throw apiError(
			422,
			"agent_provider_auth_invalid",
			"Pi auth.json의 형식이 올바르지 않습니다.",
		);
	}
	if (!isObject(parsed))
		throw apiError(
			422,
			"agent_provider_auth_invalid",
			"Pi auth.json의 형식이 올바르지 않습니다.",
		);
	return { auth: parsed, previousBytes };
}

/** The company's GitHub (`company.ghe.com`) of a stored GitHub Copilot sign-in; undefined for github.com's or none. */
export function copilotDomain(authPath: string): string | undefined {
	const stored = readAuth(authPath).auth["github-copilot"];
	const domain = isObject(stored) ? stored.enterpriseUrl : undefined;
	return typeof domain === "string" && domain ? domain : undefined;
}

/** Persist a provider API key in Pi's canonical auth.json. */
export function setPiProviderApiKey(
	providerId: string,
	apiKey: string,
	authPath: string,
): PiAuthMutation {
	const current = readAuth(authPath);
	const old = current.auth[providerId];
	const next = { type: "api_key", key: apiKey };
	if (isObject(old) && old.type === next.type && old.key === next.key)
		return {
			path: authPath,
			previousBytes: current.previousBytes,
			changed: false,
		};
	current.auth[providerId] = next;
	atomicWriteFile(
		authPath,
		`${JSON.stringify(current.auth, null, "\t")}\n`,
		0o600,
	);
	return {
		path: authPath,
		previousBytes: current.previousBytes,
		changed: true,
		removed: old,
	};
}

export function removePiProviderApiKey(
	providerId: string,
	authPath: string,
): PiAuthMutation {
	const current = readAuth(authPath);
	if (!(providerId in current.auth))
		return {
			path: authPath,
			previousBytes: current.previousBytes,
			changed: false,
		};
	const removed = current.auth[providerId];
	delete current.auth[providerId];
	atomicWriteFile(
		authPath,
		`${JSON.stringify(current.auth, null, "\t")}\n`,
		0o600,
	);
	return {
		path: authPath,
		previousBytes: current.previousBytes,
		changed: true,
		removed,
	};
}

export function restorePiAuth(mutation: PiAuthMutation): void {
	if (!mutation.changed) return;
	if (mutation.previousBytes === undefined)
		atomicWriteFile(mutation.path, "{}\n", 0o600);
	else atomicWriteFile(mutation.path, mutation.previousBytes, 0o600);
}

/**
 * Update Pi's canonical models.json while preserving unrelated providers and fields. A provider whose entry does not
 * change leaves the file alone, so storing a key keeps the comments a person wrote there.
 */
export function updatePiProviderConfig(
	data: PiProviderRegistration,
	modelsPath: string,
): PiProviderConfigMutation {
	const current = readConfig(modelsPath);
	const providers = current.config.providers as JsonObject;
	const existing = providers[data.id];
	if (existing !== undefined && !isObject(existing))
		throw apiError(
			422,
			"agent_provider_config_invalid",
			"기존 Pi 공급자 설정 형식이 올바르지 않습니다.",
		);
	const next: JsonObject = existing ? { ...existing } : {};
	if (data.name) next.name = data.name;
	if (data.baseUrl) next.baseUrl = data.baseUrl;
	if (data.api) next.api = data.api;
	if (data.authHeader !== undefined) next.authHeader = data.authHeader;
	if (data.models) {
		next.models = data.models.map((model) => ({
			...model,
			...(model.input ? { input: model.input } : {}),
		}));
	}
	if (data.apiKey) delete next.apiKey;
	if (data.clearApiKey) delete next.apiKey;
	if (data.found) {
		const { baseUrl, models } = data.found;
		const stored = (Array.isArray(next.models) ? next.models : []).filter(
			isObject,
		);
		const apis = data.api
			? [data.api]
			: [next.api, ...stored.map((model) => model.api)].filter(Boolean);
		next.api ??= apis[0] ?? "openai-completions";
		if (apis.every((api) => LISTED_APIS.has(api))) next.baseUrl = baseUrl;
		// the same server, typed with the "/v1" that its API adds by itself
		else if (existing && baseUrl === `${existing.baseUrl}/v1`)
			next.baseUrl = existing.baseUrl;
		// looking again adds and drops models; one that is still there keeps what the person set for it
		const kept = new Map(stored.map((model) => [model.id, model]));
		next.models = models.map((model) => kept.get(model.id) ?? model);
	}
	if (data.keyless) next.apiKey = NO_KEY;
	// Pi refuses an entry with a name and an API at most, which is what a key leaves behind when it moves to auth.json
	const says = Object.keys(next).some((key) => key !== "name" && key !== "api");
	const entry = says || data.name || data.api ? next : undefined;
	if (isDeepStrictEqual(entry, existing))
		return { path: modelsPath, previousBytes: current.bytes, changed: false };
	if (entry) providers[data.id] = entry;
	else delete providers[data.id];
	atomicWriteFile(
		modelsPath,
		`${JSON.stringify(current.config, null, "\t")}\n`,
		0o600,
	);
	return { path: modelsPath, previousBytes: current.bytes, changed: true };
}

export function removePiProviderConfig(
	providerId: string,
	modelsPath: string,
): PiProviderConfigMutation {
	if (!PROVIDER_ID.test(providerId))
		throw badParams("공급자 ID를 확인해 주세요.");
	const current = readConfig(modelsPath);
	const providers = current.config.providers as JsonObject;
	if (!(providerId in providers))
		return { path: modelsPath, previousBytes: current.bytes, changed: false };
	delete providers[providerId];
	atomicWriteFile(
		modelsPath,
		`${JSON.stringify(current.config, null, "\t")}\n`,
		0o600,
	);
	return { path: modelsPath, previousBytes: current.bytes, changed: true };
}

export function restorePiProviderConfig(
	mutation: PiProviderConfigMutation,
): void {
	if (!mutation.changed) return;
	if (mutation.previousBytes === undefined) {
		try {
			atomicWriteFile(
				mutation.path,
				`${JSON.stringify({ providers: {} })}\n`,
				0o600,
			);
		} catch {
			// The caller reports the original validation error. A later Pi reload will expose any filesystem failure.
		}
	} else atomicWriteFile(mutation.path, mutation.previousBytes, 0o600);
}
