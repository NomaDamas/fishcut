// How a Pi provider can be connected, what its credential is and what the person changed about it: the fields the
// connection list and the CLI read (#2590). Pi owns the providers and the credentials; no secret leaves here.
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { programCliName, terminalMenuNote } from "@fishcut/core/addons";
import {
	CLAUDE_CODE,
	OPENAI_API_BASE_URL,
	OPENAI_API_PROVIDER_ID,
	type PiAgentProvider,
	type PiCatalogProvider,
} from "@fishcut/core/agent";
import { redactSecrets } from "@fishcut/core/protocol/failure";
import { apiError } from "./errors.ts";
import { piProviderEntries } from "./pi-provider-registry.ts";

type Provider = ReturnType<ModelRuntime["getProviders"]>[number];
type Model = ReturnType<ModelRuntime["getAvailableSnapshot"]>[number];
type Entries = ReturnType<typeof piProviderEntries>;

/**
 * Providers whose account sign-in the daemon starts itself: each subscription Pi can sign in to, but for NO_SIGN_IN. What
 * each company says about it is in the decision record (#2794). The list is written out, and a test compares it with the
 * SDK, so a sign-in that a new Pi brings is somebody's choice first.
 */
export const SIGN_IN_PROVIDERS: ReadonlySet<string> = new Set([
	"openai",
	"github-copilot",
	"xai",
	"kimi-coding",
	"meta",
]);

/**
 * Subscriptions that Pi signs in to and Fishcut does not. Anthropic does not let other products offer a Claude.ai sign-in
 * or keep its tokens, so `anthropic` must never move to the list above; not even a sign-in the person already has in Pi
 * is used (`usableModels`). `openai-codex` is the ChatGPT plan again, through the Codex CLI's client; `openai` is the way
 * OpenAI opened to apps like this one, and it has every model of the other. That one, once in Pi, stays usable.
 */
export const NO_SIGN_IN: ReadonlySet<string> = new Set([
	"anthropic",
	"openai-codex",
]);

/**
 * Built-in providers that one typed key does not connect. Pi asks for a region, a project or an account ID as well
 * (Bedrock, Cloudflare, Vertex) or has only an account sign-in (`openai-codex`). `azure` also needs its resource's
 * address from the environment, and `typesafe` has no model an agent can use. The test compares this set with the SDK.
 */
export const NOT_ONE_KEY: ReadonlySet<string> = new Set([
	"amazon-bedrock",
	"azure",
	"cloudflare-ai-gateway",
	"cloudflare-workers-ai",
	"google-vertex",
	"openai-codex",
	"typesafe",
]);

/** A provider as Pi ships it: its name, and every address its requests go to. */
interface ShippedProvider {
	readonly name: string;
	readonly addresses: ReadonlySet<string>;
}

let shipped: ReadonlyMap<string, ShippedProvider> | undefined;
/** The providers Pi ships, by ID: what a runtime lists without the person's files. They change only with the SDK. */
export async function shippedProviders(): Promise<
	ReadonlyMap<string, ShippedProvider>
> {
	if (shipped) return shipped;
	const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
	const bare = await ModelRuntime.create({
		credentials: {
			read: async () => undefined,
			list: async () => [],
			modify: async () => undefined,
			delete: async () => {},
		},
		modelsPath: null,
		refreshOnCreate: false,
	});
	shipped = new Map(
		bare
			.getProviders()
			.map((provider) => [
				provider.id,
				{ name: provider.name, addresses: new Set(addressesOf(provider)) },
			]),
	);
	return shipped;
}

/** Where a provider and each of its models send requests, one spelling an address. Some that Pi ships are no URL yet. */
function addressesOf(provider: Provider): string[] {
	const models = provider.getAllModels?.() ?? provider.getModels();
	return [provider.baseUrl ?? "", ...models.map((model) => model.baseUrl)].map(
		plainAddress,
	);
}

/** One spelling of an address. */
export const plainAddress = (address: string): string =>
	(URL.canParse(address) ? new URL(address).href : address).replace(/\/+$/, "");

/**
 * An address that is not Pi's and that a shipped provider sends requests to. Without an entry of the person's there is
 * none: a newer model list brings no address (pi-model-lists.ts).
 */
function otherAddress(
	provider: Provider,
	own: ShippedProvider,
	entries: Entries,
): string | undefined {
	if (entries && !entries[provider.id]) return undefined;
	return addressesOf(provider).find((address) => !own.addresses.has(address));
}

function customized(
	provider: Provider,
	own: ShippedProvider,
	entries: Entries,
): PiAgentProvider["customized"] {
	if (otherAddress(provider, own, entries)) return "address";
	return Object.keys(Object(entries?.[provider.id])).length
		? "settings"
		: undefined;
}

/** Refuses a sign-in at a provider that sends its requests elsewhere: the token of the person's plan would go there too. */
export async function refuseOtherAddress(
	runtime: ModelRuntime,
	id: string,
	modelsPath: string,
): Promise<void> {
	const own = (await shippedProviders()).get(id);
	const provider = runtime.getProvider(id);
	const address =
		own &&
		provider &&
		otherAddress(provider, own, piProviderEntries(modelsPath));
	if (address)
		throw apiError(
			409,
			"sign_in_custom_address",
			`${own.name}의 주소를 다른 곳(${redactSecrets(address)})으로 바꿔 두어 로그인하지 않았습니다. 로그인 정보가 그 주소로 가기 때문입니다. \`${programCliName()} agent providers remove ${id}\`로 그 설정을 지운 뒤 다시 시도하세요.${terminalMenuNote()}`,
		);
}

function connectWays(id: string, builtIn: boolean): PiAgentProvider["connect"] {
	if (!builtIn) return ["api_key"];
	if (id === OPENAI_API_PROVIDER_ID) return ["api_key"];
	return [
		...(SIGN_IN_PROVIDERS.has(id) ? (["sign_in"] as const) : []),
		...(NOT_ONE_KEY.has(id) ? [] : (["api_key"] as const)),
	];
}

function authKind(
	runtime: ModelRuntime,
	id: string,
): NonNullable<PiAgentProvider["auth_kind"]> {
	if (runtime.isUsingSubscription(id)) return "subscription";
	return runtime.isUsingOAuth(id) ? "account" : "api_key";
}

const ANTHROPIC = "anthropic";
/** The start of a Claude account's token, which Pi also takes in the place of an API key. */
const CLAUDE_TOKEN = "sk-ant-oat";
const claudeAccounts = new WeakMap<ModelRuntime, Promise<boolean>>();
/**
 * Whether Pi would send Anthropic's requests with a Claude account: a sign-in of its own, or a token of one. Looked at
 * once a runtime, because a credential that changes makes a new one.
 */
export function usesClaudeAccount(runtime: ModelRuntime): Promise<boolean> {
	const known = claudeAccounts.get(runtime);
	if (known) return known;
	const look = async () => {
		if (runtime.isUsingOAuth(ANTHROPIC)) return true;
		if (!runtime.hasConfiguredAuth(ANTHROPIC)) return false;
		// a key that cannot be read is none of an account, and a request with it fails for itself
		const { auth } = (await runtime
			.getAuth(ANTHROPIC)
			.catch(() => undefined)) ?? { auth: undefined };
		return [auth?.apiKey, ...Object.values(auth?.headers ?? {})].some((value) =>
			value?.includes(CLAUDE_TOKEN),
		);
	};
	const looking = look();
	claudeAccounts.set(runtime, looking);
	return looking;
}

/**
 * The models of Pi that a conversation can be answered with. Those Pi reaches with a Claude account are not among them:
 * Anthropic lets no other app send requests with one (#2826). Nor is a provider of the person's own that has the name of
 * this computer's Claude Code.
 */
export async function usableModels(
	runtime: ModelRuntime,
): Promise<readonly Model[]> {
	const unused = new Set([
		CLAUDE_CODE,
		...((await usesClaudeAccount(runtime)) ? [ANTHROPIC] : []),
	]);
	return runtime
		.getAvailableSnapshot()
		.filter(({ provider }) => !unused.has(provider));
}

/** Every provider of a runtime as the connection list shows it. Never a credential. */
export async function providerSummary(
	runtime: ModelRuntime,
	modelsPath: string,
): Promise<PiAgentProvider[]> {
	const builtIn = await shippedProviders();
	const entries = piProviderEntries(modelsPath);
	// a GitHub Copilot account can use some of the models Pi knows, or none
	const usable = await usableModels(runtime);
	const claudeAccount = await usesClaudeAccount(runtime);
	const providers = runtime
		.getProviders()
		.filter(({ id }) => id !== CLAUDE_CODE);
	const summaries = providers.map((provider): PiAgentProvider => {
		const auth = runtime.getProviderAuthStatus(provider.id);
		const own = builtIn.get(provider.id);
		const isOpenAiApi =
			provider.id === OPENAI_API_PROVIDER_ID &&
			provider.name === "OpenAI API" &&
			provider.baseUrl === OPENAI_API_BASE_URL;
		const changed = own && customized(provider, own, entries);
		return {
			id: provider.id,
			name: isOpenAiApi ? "OpenAI API" : provider.name,
			...(provider.baseUrl ? { base_url: provider.baseUrl } : {}),
			configured: auth.configured,
			...(auth.source ? { auth_source: auth.source } : {}),
			built_in: own !== undefined || isOpenAiApi,
			...(auth.configured ? { auth_kind: authKind(runtime, provider.id) } : {}),
			connect: connectWays(provider.id, own !== undefined || isOpenAiApi),
			...(changed ? { customized: changed } : {}),
			...(provider.id === ANTHROPIC && claudeAccount
				? { not_used: true as const }
				: {}),
			models: (auth.configured
				? usable.filter((model) => model.provider === provider.id)
				: provider.getModels()
			).map((model) => ({
				id: model.id,
				label: model.name,
				api: model.api,
				reasoning: model.reasoning,
				...(model.promptCache ? { prompt_cache: model.promptCache } : {}),
			})),
		};
	});
	if (
		!summaries.some((provider) => provider.id === OPENAI_API_PROVIDER_ID) &&
		!entries?.[OPENAI_API_PROVIDER_ID]
	)
		summaries.push({
			id: OPENAI_API_PROVIDER_ID,
			name: "OpenAI API",
			configured: false,
			built_in: true,
			connect: ["api_key"],
			models: [],
		});
	return summaries;
}

/** The providers of the models a picker offers: their names, and which one the person's ChatGPT plan pays for. */
export function catalogProviders(
	runtime: ModelRuntime,
	models: readonly { provider: string }[],
): Record<string, PiCatalogProvider> {
	return Object.fromEntries(
		[...new Set(models.map((model) => model.provider))].map((id) => [
			id,
			{
				name:
					id === CLAUDE_CODE
						? "Claude, 이 컴퓨터의 Claude Code로 실행"
						: (runtime.getProvider(id)?.name ??
							(id === OPENAI_API_PROVIDER_ID ? "OpenAI API" : id)),
				...(id === "openai" && runtime.isUsingOAuth(id)
					? { chatgpt_plan: true as const }
					: {}),
			},
		]),
	);
}
