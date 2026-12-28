// What the settings know about the model services of the AI 작업실 (#2590, glossary 모델 연결) beyond what the daemon says:
// a logo, the page where a key is made, the subscription behind an account sign-in (#2794), the line under a connected
// one's name, and what the 서비스 연결 menu holds. The daemon decides which services there are and how each can be
// connected (`connect`).
import {
	OPENAI_API_PROVIDER_ID,
	type PiAgentProvider,
} from "@fishcut/core/agent";
import type { ReactNode } from "react";
import {
	AnthropicIcon,
	ClaudeIcon,
	CopilotIcon,
	DeepSeekIcon,
	GeminiIcon,
	KimiIcon,
	LmStudioIcon,
	type MenuEntry,
	MetaIcon,
	MistralIcon,
	MoreIcon,
	OllamaIcon,
	OpenAiIcon,
	OpenCodeIcon,
	OpenRouterIcon,
	PlugIcon,
	ServerIcon,
	separator,
} from "@/shared/ui";

type Logo = (p: { size?: number }) => ReactNode;

interface ModelService {
	/** The name people know it by, when Pi's is another one. */
	readonly name?: string;
	readonly logo: Logo;
	/** Where its key is made. */
	readonly keyPage?: string;
	/** Its keys are made from the subscription and draw on it. */
	readonly planKey?: true;
}

const SERVICES: Readonly<Record<string, ModelService>> = {
	anthropic: {
		logo: AnthropicIcon,
		keyPage: "https://platform.claude.com/settings/keys",
	},
	openai: {
		logo: OpenAiIcon,
		keyPage: "https://platform.openai.com/api-keys",
	},
	[OPENAI_API_PROVIDER_ID]: {
		name: "OpenAI API",
		logo: OpenAiIcon,
		keyPage: "https://platform.openai.com/api-keys",
	},
	google: {
		name: "Google Gemini",
		logo: GeminiIcon,
		keyPage: "https://aistudio.google.com/apikeys",
	},
	openrouter: {
		logo: OpenRouterIcon,
		keyPage: "https://openrouter.ai/settings/keys",
	},
	deepseek: {
		logo: DeepSeekIcon,
		keyPage: "https://platform.deepseek.com/api_keys",
	},
	mistral: {
		logo: MistralIcon,
		keyPage: "https://console.mistral.ai/api-keys",
	},
	"github-copilot": { logo: CopilotIcon },
	"kimi-coding": {
		logo: KimiIcon,
		keyPage: "https://www.kimi.com/code/console",
		planKey: true,
	},
	meta: { logo: MetaIcon },
	"openai-codex": { logo: OpenAiIcon },
	opencode: { logo: OpenCodeIcon },
	"opencode-go": { logo: OpenCodeIcon },
};

/** A subscription the daemon signs in to: its name in the menu, on the row and in the dialog, and what it gives. */
interface Subscription {
	readonly name: string;
	readonly logo: Logo;
	/** What signing in gives, and what the person would not expect of it. */
	readonly about: string;
	/** The button that opens the browser. */
	readonly start: string;
	/** The service signs in an account without a plan too, and says so only when a model is asked. */
	readonly unchecked?: true;
}

/** Pi signs in there with the ID of the company's own tool (decision record, #2794). */
const asTheirTool = (company: string, tool = "") =>
	`Fishcut 대신 ${company} 도구의 이름${tool}으로 로그인하므로, 회사가 막으면 연결이 끊기거나 계정이 제한될 수 있습니다.`;

/** By the provider's ID. A test compares the IDs with the daemon's (`SIGN_IN_PROVIDERS`). */
export const SUBSCRIPTIONS: Readonly<Record<string, Subscription>> = {
	openai: {
		name: "ChatGPT",
		logo: OpenAiIcon,
		about: "ChatGPT 구독(Go, Plus, Pro, Business)으로 OpenAI 모델을 씁니다.",
		start: "ChatGPT로 계속하기",
	},
	"github-copilot": {
		name: "GitHub Copilot",
		logo: CopilotIcon,
		about: `GitHub Copilot 구독의 모델을 쓰고, 계정에서 아직 켜지 않은 모델은 켭니다. ${asTheirTool("GitHub", "(GitHub Copilot Plugin)")}`,
		start: "GitHub로 계속하기",
	},
	xai: {
		name: "Grok",
		logo: PlugIcon,
		about: "SuperGrok이나 X Premium 구독으로 Grok 모델을 씁니다.",
		start: "Grok으로 계속하기",
		unchecked: true,
	},
	"kimi-coding": {
		name: "Kimi",
		logo: KimiIcon,
		about: `Kimi 구독으로 Kimi Code의 모델을 씁니다. ${asTheirTool("Kimi")} Kimi는 다른 앱에 구독에서 만든 API 키로 연결하라고 안내하고, 그 키도 같은 구독을 씁니다.`,
		start: "Kimi로 계속하기",
		unchecked: true,
	},
	meta: {
		name: "Meta",
		logo: MetaIcon,
		about: `Meta의 Muse 구독으로 Muse 모델을 씁니다. ${asTheirTool("Meta")}`,
		start: "Meta로 계속하기",
	},
};

/** The accounts of the menu. Anthropic lets no other app sign in to one: Claude's item leads to the two ways there are. */
const ACCOUNTS = [
	"openai",
	"anthropic",
	"github-copilot",
	"xai",
	"kimi-coding",
	"meta",
];

/** The services the menu names first; every other one that takes a key is under 그 밖의 서비스. */
const FIRST = [
	"anthropic",
	"openai",
	OPENAI_API_PROVIDER_ID,
	"google",
	"openrouter",
	"deepseek",
	"mistral",
];

/** A program on this computer that answers with models, at the address it uses unless it was told another one. */
export interface LocalServer {
	readonly id: string;
	readonly name: string;
	readonly address: string;
	readonly logo: Logo;
}

export const LOCAL_SERVERS: readonly LocalServer[] = [
	{
		id: "ollama",
		name: "Ollama",
		address: "http://127.0.0.1:11434",
		logo: OllamaIcon,
	},
	{
		id: "lmstudio",
		name: "LM Studio",
		address: "http://127.0.0.1:1234",
		logo: LmStudioIcon,
	},
];

/** Two addresses of one server compare equal: with or without the `/v1` the daemon adds, by name or by number. */
function serverAt(address: string | undefined): string | undefined {
	const full = address === undefined ? undefined : serverAddress(address);
	if (!full) return undefined;
	const { host, pathname } = new URL(full);
	const path = pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
	return host.replace(/^localhost(?=:|$)/, "127.0.0.1") + path;
}

/** The program a server is: known by its usual address, else by the ID the 서비스 연결 menu gave it (another port or computer). */
const localServer = (p: PiAgentProvider) =>
	LOCAL_SERVERS.find((s) => serverAt(s.address) === serverAt(p.base_url)) ??
	LOCAL_SERVERS.find((s) => s.id === p.id);

export const serviceName = (p: PiAgentProvider): string =>
	(p.built_in && SERVICES[p.id]?.name) || p.name;

export const serviceLogo = (p: PiAgentProvider): Logo =>
	p.built_in
		? (SERVICES[p.id]?.logo ?? PlugIcon)
		: (localServer(p)?.logo ?? ServerIcon);

export const keyPage = (p: PiAgentProvider): string | undefined =>
	p.built_in ? SERVICES[p.id]?.keyPage : undefined;

/** Connected with an account (a plan or a sign-in made in Pi) and not with a key. */
export const signedIn = (p: PiAgentProvider): boolean =>
	p.configured && p.auth_kind !== undefined && p.auth_kind !== "api_key";

/** The key comes from the daemon's environment: nothing here can take it away. */
export const fromEnvironment = (p: PiAgentProvider): boolean =>
	p.configured && p.auth_source === "environment";

/** The services that get a row: the connected ones, and every server the person added. */
export const isConnection = (p: PiAgentProvider): boolean =>
	p.configured || !p.built_in;

/** Whether there is something here to take away: a server the person added, or a credential Pi keeps for a service. */
export const canLeave = (p: PiAgentProvider): boolean =>
	!p.built_in || (p.configured && !fromEnvironment(p));

/** The subscription of a service that the daemon signs in to. */
export const subscription = (p: PiAgentProvider): Subscription | undefined =>
	p.connect.includes("sign_in") ? SUBSCRIPTIONS[p.id] : undefined;

/** What an account pays with that only Pi signs in to. */
const IN_PI: Readonly<Record<string, string>> = {
	anthropic: "Claude 구독",
	"openai-codex": "ChatGPT 구독",
};

/** The line under a service's name: what it is connected with. */
export function connectionText(p: PiAgentProvider): string {
	if (!p.built_in)
		return [
			p.base_url,
			`모델 ${p.models.length}개`,
			...(p.configured ? [] : ["API 키가 필요합니다"]),
		]
			.filter(Boolean)
			.join(", ");
	const own = subscription(p);
	const paid = signedIn(p)
		? own
			? `${own.name} 구독${p.models.length ? " 사용 중" : ", 쓸 수 있는 모델 없음"}`
			: `${IN_PI[p.id] ?? "계정"}, Pi에서 로그인함`
		: fromEnvironment(p)
			? "환경 변수에서 읽은 API 키"
			: "API 키";
	return p.customized === "address"
		? `${paid}, Pi 설정에서 바꾼 주소로 보냄`
		: paid;
}

/** What the row says right after a sign-in. */
export function signedInText(p: PiAgentProvider): string {
	if (!p.models.length)
		return "로그인했지만 이 계정으로 쓸 수 있는 모델이 없습니다. 구독과 조직 설정을 확인하세요.";
	return subscription(p)?.unchecked
		? "로그인했습니다. 구독이 있는 계정인지는 첫 대화에서 알 수 있습니다."
		: `연결했습니다. ${connectionText(p)}`;
}

/** What the use of a key costs at a service Pi ships. */
export const keyCost = (p: PiAgentProvider): string =>
	SERVICES[p.id]?.planKey
		? `쓴 만큼 ${SUBSCRIPTIONS[p.id]?.name} 구독 사용량이 줄어듭니다.`
		: `쓴 만큼 ${serviceName(p)}에서 요금을 청구합니다.`;

/** What the menu of a row can ask for. */
export type ConnectionAction = "models" | "sign-in" | "key" | "remove";

const item = (id: ConnectionAction, label: string): MenuEntry => ({
	kind: "item",
	id,
	label,
});

/** The menu of a connected service. Empty when nothing here can change it. */
export function connectionActions(p: PiAgentProvider): MenuEntry[] {
	const account = signedIn(p);
	const own = subscription(p);
	const change: MenuEntry[] = [
		...(!p.built_in && p.base_url ? [item("models", "모델 다시 찾기")] : []),
		...(own
			? [
					item(
						"sign-in",
						account ? "다시 로그인" : `${own.name} 구독으로 바꾸기`,
					),
				]
			: []),
		...(p.connect.includes("api_key") &&
		(p.id !== "openai" || p.auth_kind === "api_key")
			? [
					item(
						"key",
						account
							? "API 키로 바꾸기"
							: p.auth_source === "stored"
								? "API 키 바꾸기"
								: "API 키 넣기",
					),
				]
			: []),
	];
	if (!canLeave(p)) return change;
	return [
		...change,
		...(change.length ? [separator] : []),
		{ kind: "item", id: "remove", label: "연결 해제", danger: true },
	];
}

const icon = (Logo: Logo) => Logo({ size: 15 });

/**
 * What 서비스 연결 offers: accounts, the first services that take a key, this computer's servers. A service that is
 * connected already is left out; its own row changes it.
 */
export function connectEntries(
	providers: readonly PiAgentProvider[],
): MenuEntry[] {
	const free = (id: string) =>
		providers.find((p) => p.id === id && p.built_in && !p.configured);
	const keyed = providers.filter(
		(p) =>
			p.built_in &&
			!p.configured &&
			p.connect.includes("api_key") &&
			p.id !== "openai",
	);
	const first = FIRST.flatMap((id) => keyed.find((p) => p.id === id) ?? []);
	const rest = keyed.filter((p) => !first.includes(p));
	const accounts = ACCOUNTS.flatMap((id): MenuEntry[] => {
		const service = free(id);
		const own = service && subscription(service);
		if (own)
			return [
				{
					kind: "item",
					id: `sign-in:${id}`,
					label: own.name,
					icon: icon(own.logo),
				},
			];
		return service && id === "anthropic"
			? [
					{
						kind: "item",
						id: "claude",
						label: "Claude",
						hint: "Claude Code로 쓰기",
						icon: icon(ClaudeIcon),
					},
				]
			: [];
	});
	const keys: MenuEntry[] = [
		...first.map(
			(p): MenuEntry => ({
				kind: "item",
				id: `key:${p.id}`,
				label: serviceName(p),
				icon: icon(serviceLogo(p)),
			}),
		),
		...(rest.length
			? [
					{
						kind: "item",
						id: "more",
						label: "그 밖의 서비스",
						icon: icon(MoreIcon),
						submenu: rest.map(
							(p): MenuEntry => ({
								kind: "item",
								id: `key:${p.id}`,
								label: serviceName(p),
							}),
						),
					} as const,
				]
			: []),
	];
	const added = providers.filter((p) => !p.built_in);
	const servers: MenuEntry[] = [
		...LOCAL_SERVERS.filter(
			(s) => !added.some((p) => serverAt(p.base_url) === serverAt(s.address)),
		).map(
			(s): MenuEntry => ({
				kind: "item",
				id: `server:${s.id}`,
				label: s.name,
				icon: icon(s.logo),
			}),
		),
		{
			kind: "item",
			id: "server:",
			label: "다른 서버",
			hint: "주소 입력",
			icon: icon(ServerIcon),
		},
	];
	const group = (label: string, entries: MenuEntry[]): MenuEntry[] =>
		entries.length ? [{ kind: "heading", label }, ...entries] : [];
	return [
		...group("구독 계정", accounts),
		...group("API 키", keys),
		...group("내 컴퓨터", servers),
	];
}

/** What was typed as an http(s) address, `http://` added when it was left out; undefined when it is none. */
export function serverAddress(typed: string): string | undefined {
	const text = typed.trim();
	if (!text) return undefined;
	const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
	try {
		const url = new URL(full);
		return /^https?:$/.test(url.protocol) && !url.username && !url.password
			? full
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * The provider ID a server is saved under. A server that is there already at this address keeps its own, so adding it
 * again looks for its models again. A new one gets its name in ASCII, and a number when another provider has that ID.
 */
export function serverId(
	name: string,
	address: string,
	providers: readonly PiAgentProvider[],
): string {
	const same = providers.find(
		(p) => !p.built_in && serverAt(p.base_url) === serverAt(address),
	);
	if (same) return same.id;
	const ascii = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^[^a-z]+|-+$/g, "")
		.slice(0, 40);
	const id = ascii.length > 1 ? ascii : "server";
	const taken = new Set(providers.map((p) => p.id));
	for (let n = 1; ; n++) {
		const next = n === 1 ? id : `${id}-${n}`;
		if (!taken.has(next)) return next;
	}
}
