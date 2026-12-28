// What 모델과 연결 says and offers for the services the daemon names (#2590, #2794): the rows' texts and menus, the 서비스 연결
// menu, a new server's ID, and the summary of the folded 만들기와 분석 모델 groups. The screen is
// model-connections.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import type { PiAgentProvider } from "@fishcut/core/agent";
import type { ProviderDiscovery } from "@fishcut/core/providers";
import apiKeys from "../../../packages/core/providers/api-keys.json" with {
	type: "json",
};
import { SIGN_IN_PROVIDERS } from "../../server/src/pi-provider-connect.ts";
import {
	connectEntries,
	connectionActions,
	connectionText,
	isConnection,
	keyCost,
	keyPage,
	SUBSCRIPTIONS,
	serverAddress,
	serverId,
	serviceLogo,
	serviceName,
	signedInText,
} from "../src/pages/settings/ui/model-services.ts";
import type { MenuEntry } from "../src/shared/ui/ContextMenu.tsx";
import { OllamaIcon, ServerIcon } from "../src/shared/ui/icons.tsx";
import { groupSummary } from "../src/shared/ui/ProviderBrowser.tsx";

const service = (
	id: string,
	over: Partial<PiAgentProvider> = {},
): PiAgentProvider => ({
	id,
	name: id,
	configured: false,
	built_in: true,
	connect: ["api_key"],
	models: [],
	...over,
});
const openai = (over: Partial<PiAgentProvider> = {}) =>
	service("openai", {
		name: "OpenAI",
		connect: ["sign_in", "api_key"],
		...over,
	});
const server = (over: Partial<PiAgentProvider> = {}) =>
	service("home", {
		name: "집 서버",
		built_in: false,
		configured: true,
		auth_kind: "api_key",
		auth_source: "models_json_key",
		base_url: "http://127.0.0.1:11434/v1",
		...over,
	});
const key = { configured: true, auth_kind: "api_key" } as const;
const stored = { ...key, auth_source: "stored" } as const;
const account: Partial<PiAgentProvider> = {
	configured: true,
	auth_kind: "subscription",
	auth_source: "stored",
	models: [{ id: "m", label: "M", api: "openai-responses", reasoning: false }],
};
/** An account at one of the services the daemon signs in to. */
const signedIn = (id: string, over: Partial<PiAgentProvider> = {}) =>
	service(id, { ...account, connect: ["sign_in", "api_key"], ...over });

/** The menu as a person reads it: headings, then the items' IDs. */
const read = (entries: readonly MenuEntry[]) =>
	entries.map((e) =>
		e.kind === "heading" ? `[${e.label}]` : e.kind === "item" ? e.id : "-",
	);
const labels = (entries: readonly MenuEntry[]) =>
	entries.map((e) => (e.kind === "item" ? e.label : "-"));

describe("connected services", () => {
	test("a service has a row when it is connected, and a server the person added always has one", () => {
		expect(isConnection(service("groq"))).toBe(false);
		expect(isConnection(service("groq", key))).toBe(true);
		expect(isConnection(server({ configured: false }))).toBe(true);
	});
	test("the line under the name says what pays: a plan, a key, or where the server is", () => {
		expect(connectionText(openai(account))).toBe("ChatGPT 구독 사용 중");
		expect(connectionText(signedIn("xai"))).toBe("Grok 구독 사용 중");
		// signed in, and its organization has turned every model off
		expect(connectionText(signedIn("github-copilot", { models: [] }))).toBe(
			"GitHub Copilot 구독, 쓸 수 있는 모델 없음",
		);
		expect(connectionText(openai(stored))).toBe("API 키");
		expect(
			connectionText(
				service("openai-api", {
					name: "OpenAI API",
					...stored,
				}),
			),
		).toBe("API 키");
		expect(connectionText(service("anthropic", account))).toBe(
			"Claude 구독, Pi에서 로그인함",
		);
		expect(
			connectionText(
				service("elsewhere", { ...account, auth_kind: "account" }),
			),
		).toBe("계정, Pi에서 로그인함");
		expect(
			connectionText(service("groq", { ...key, auth_source: "environment" })),
		).toBe("환경 변수에서 읽은 API 키");
		// a key that goes to an address the person wrote in Pi's settings says so
		expect(
			connectionText(service("groq", { ...stored, customized: "address" })),
		).toBe("API 키, Pi 설정에서 바꾼 주소로 보냄");
		expect(
			connectionText(service("groq", { ...stored, customized: "settings" })),
		).toBe("API 키");
		expect(connectionText(server())).toBe(
			"http://127.0.0.1:11434/v1, 모델 0개",
		);
		expect(connectionText(server({ configured: false }))).toContain(
			"API 키가 필요합니다",
		);
	});
	test("a sign-in that just ended says no more than it knows of the plan", () => {
		expect(signedInText(signedIn("openai"))).toBe(
			"연결했습니다. ChatGPT 구독 사용 중",
		);
		// these two sign in an account without a plan as well
		for (const id of ["xai", "kimi-coding"])
			expect(signedInText(signedIn(id))).toBe(
				"로그인했습니다. 구독이 있는 계정인지는 첫 대화에서 알 수 있습니다.",
			);
		expect(signedInText(signedIn("github-copilot", { models: [] }))).toBe(
			"로그인했지만 이 계정으로 쓸 수 있는 모델이 없습니다. 구독과 조직 설정을 확인하세요.",
		);
	});
	test("a key is a bill of its own, but for a service whose keys draw on the plan", () => {
		expect(keyCost(openai(account))).toBe(
			"쓴 만큼 OpenAI에서 요금을 청구합니다.",
		);
		expect(keyCost(service("groq", { name: "Groq" }))).toBe(
			"쓴 만큼 Groq에서 요금을 청구합니다.",
		);
		expect(keyCost(service("kimi-coding"))).toBe(
			"쓴 만큼 Kimi 구독 사용량이 줄어듭니다.",
		);
		expect(keyCost(service("openai-api", { name: "OpenAI API" }))).toBe(
			"쓴 만큼 OpenAI API에서 요금을 청구합니다.",
		);
	});
	test("a server has the logo of its program: by the usual address, or by the ID it was added with", () => {
		const elsewhere = { base_url: "http://192.168.0.9:9000/v1" };
		expect(serviceLogo(server())).toBe(OllamaIcon);
		expect(serviceLogo(server({ id: "ollama", ...elsewhere }))).toBe(
			OllamaIcon,
		);
		expect(serviceLogo(server(elsewhere))).toBe(ServerIcon);
	});
	test("a row's menu changes what the daemon can change, and takes away what is stored here", () => {
		expect(labels(connectionActions(openai(account)))).toEqual([
			"다시 로그인",
			"-",
			"연결 해제",
		]);
		expect(labels(connectionActions(openai(stored)))).toEqual([
			"ChatGPT 구독으로 바꾸기",
			"API 키 바꾸기",
			"-",
			"연결 해제",
		]);
		// a key of the environment is not ours to remove
		expect(
			labels(
				connectionActions(
					service("groq", { ...key, auth_source: "environment" }),
				),
			),
		).toEqual(["API 키 넣기"]);
		// the server itself is, wherever its key comes from
		for (const auth_source of ["models_json_key", "environment"] as const)
			expect(labels(connectionActions(server({ auth_source })))).toEqual([
				"모델 다시 찾기",
				"API 키 넣기",
				"-",
				"연결 해제",
			]);
		// signed in to in Pi, and nothing here connects it
		expect(
			labels(
				connectionActions(service("openai-codex", { ...account, connect: [] })),
			),
		).toEqual(["연결 해제"]);
	});
});

describe("서비스 연결", () => {
	const all = [
		service("xai", { connect: ["sign_in", "api_key"] }),
		service("github-copilot", { connect: ["sign_in", "api_key"] }),
		service("anthropic"),
		service("groq"),
		service("mistral"),
		openai(),
		service("openai-api", { name: "OpenAI API" }),
		service("google", { name: "Google" }),
		// one key does not connect it
		service("amazon-bedrock", { connect: [] }),
	];
	test("accounts first, then the services that take a key, the known ones by themselves, then this computer", () => {
		expect(read(connectEntries(all))).toEqual([
			"[구독 계정]",
			"sign-in:openai",
			"claude",
			"sign-in:github-copilot",
			"sign-in:xai",
			"[API 키]",
			"key:anthropic",
			"key:openai-api",
			"key:google",
			"key:mistral",
			"more",
			"[내 컴퓨터]",
			"server:ollama",
			"server:lmstudio",
			"server:",
		]);
		const more = connectEntries(all).find(
			(e) => e.kind === "item" && e.id === "more",
		);
		expect(more?.kind === "item" && more.submenu && read(more.submenu)).toEqual(
			["key:xai", "key:github-copilot", "key:groq"],
		);
	});
	test("every subscription the daemon signs in to is in the menu, with its own words", () => {
		const ids = Object.keys(SUBSCRIPTIONS);
		expect(ids.sort()).toEqual([...SIGN_IN_PROVIDERS].sort());
		const menu = connectEntries(
			ids.map((id) => service(id, { connect: ["sign_in"] })),
		);
		expect(
			read(menu)
				.slice(1, 1 + ids.length)
				.sort(),
		).toEqual(ids.map((id) => `sign-in:${id}`).sort());
		// where Pi signs in as the company's own tool, the person reads it before the browser opens
		expect(
			ids.filter((id) =>
				SUBSCRIPTIONS[id]?.about.includes("계정이 제한될 수 있습니다"),
			),
		).toEqual(["github-copilot", "kimi-coding", "meta"]);
		// one that a newer daemon signs in to and that has no words here is not offered
		expect(
			read(connectEntries([service("new-plan", { connect: ["sign_in"] })])),
		).not.toContain("sign-in:new-plan");
	});
	test("what is connected is not offered again; a service of the environment is connected too", () => {
		const menu = read(
			connectEntries([
				openai(account),
				service("anthropic", stored),
				service("groq", { ...key, auth_source: "environment" }),
				server(),
			]),
		);
		// Ollama is there: the server at its address
		expect(menu).toEqual(["[내 컴퓨터]", "server:lmstudio", "server:"]);
		// a server under the name of a service is not that service
		expect(
			read(connectEntries([openai({ built_in: false, ...stored })])),
		).not.toContain("sign-in:openai");
	});
	test("a key page is the one the API 키 section links to", () => {
		expect(keyPage(service("google"))).toBe(apiKeys.GEMINI_API_KEY.url);
		expect(keyPage(service("openrouter"))).toBe(apiKeys.OPENROUTER_API_KEY.url);
		expect(serviceName(service("google", { name: "Google" }))).toBe(
			"Google Gemini",
		);
		// a server of the person's own under that ID keeps its own name and has no such page
		const own = service("google", { name: "내 구글", built_in: false });
		expect(keyPage(own)).toBeUndefined();
		expect(serviceName(own)).toBe("내 구글");
	});
});

describe("a server of the person's own", () => {
	test("an address may leave http:// out; anything but http(s) is none", () => {
		expect(serverAddress(" 127.0.0.1:8000 ")).toBe("http://127.0.0.1:8000");
		expect(serverAddress("localhost:1234/v1")).toBe("http://localhost:1234/v1");
		expect(serverAddress("https://llm.example.test/v1")).toBe(
			"https://llm.example.test/v1",
		);
		for (const none of [
			"",
			"  ",
			"http://",
			"ftp://x",
			"file:///etc/passwd",
			"https://user:pw@host.test",
		])
			expect(serverAddress(none)).toBeUndefined();
	});
	test("its ID is its name in ASCII, a new number when that is taken, and the old one at the same address", () => {
		const id = (name: string, address: string, list = [server()]) =>
			serverId(name, address, list);
		expect(id("LM Studio", "http://127.0.0.1:1234")).toBe("lm-studio");
		expect(id("작업실 서버", "http://10.0.0.2:8000")).toBe("server");
		expect(id("192.168.0.5:8000", "http://192.168.0.5:8000")).toBe("server");
		expect(
			id("OpenAI", "http://10.0.0.2:8000", [
				openai(),
				server({ id: "openai-2", base_url: "http://10.0.0.3" }),
			]),
		).toBe("openai-3");
		for (const same of [
			"http://127.0.0.1:11434",
			"http://localhost:11434/v1/",
			"127.0.0.1:11434/v1",
		])
			expect(id("Ollama", same)).toBe("home");
		// another path of the same machine is another server
		expect(id("Ollama", "http://127.0.0.1:11434/openai/v1")).toBe("ollama");
		for (const name of ["x", "9", "-", "a".repeat(90)])
			expect(id(name, "http://10.0.0.9")).toMatch(/^[a-z][a-z0-9_-]{1,63}$/);
	});
});

test("a folded group counts its providers and what waits for the person", () => {
	const provider = (over: Partial<ProviderDiscovery>) =>
		({
			runs: "api",
			connection: "connected",
			error: null,
			stale: false,
			models: [],
			...over,
		}) as ProviderDiscovery;
	expect(groupSummary([provider({}), provider({})])).toBe("공급자 2개");
	expect(
		groupSummary([
			provider({ connection: "key_missing" }),
			provider({ connection: "key_missing" }),
			provider({ connection: "rejected" }),
			provider({ runs: "local", tools: "missing" }),
			provider({ stale: true }),
		]),
	).toBe("공급자 5개, 설치 필요 1개, 키 없음 2개, 인증 거절 1개");
});
