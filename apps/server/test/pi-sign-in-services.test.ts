// The code sign-ins the daemon runs (#2794), with Pi's own code for them and stand-ins of GitHub, xAI, Kimi and Meta.
// pi-sign-in.ts knows what Pi asks first, how it gives an address and a code, and the sentences it ends with; a new Pi
// that changes one of them fails here. `fetch` is replaced, so nothing leaves this process, and a request that no
// stand-in expects fails its sign-in. Pi waits a second before it first asks how a sign-in went, so they run together.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { ApiError } from "../src/errors.ts";
import {
	providerSummary,
	refuseOtherAddress,
	SIGN_IN_PROVIDERS,
} from "../src/pi-provider-connect.ts";
import { copilotDomain } from "../src/pi-provider-registry.ts";
import { PiSignIn, piLogin } from "../src/pi-sign-in.ts";

/** What becomes of a sign-in. The stand-ins read it from the device code they gave, and then from their own tokens. */
type Way = "yes" | "no" | "late" | "no plan" | "broken" | "waiting";
interface Reply {
	status?: number;
	body: unknown;
}
/** A stand-in: its answer to a request, by the way of the sign-in that sent it. */
type StandIn = (way: Way, request: Request) => Reply;

const SECRET = "what-only-the-service-said";
const NEVER = 4102444800; // 2100-01-01
/** A model whose policy an account has not turned on yet. Pi turns it on. */
const NEW_MODEL = "claude-opus-5.5";
/** Set: the organization of the GitHub account has turned every model off. */
let modelsOff = false;

/** RFC 8628, as three of them answer a program that asks whether the person is done. */
const token =
	(yes: object, refused = 400): StandIn =>
	(way) =>
		({
			yes: { body: yes },
			no: { status: refused, body: { error: "access_denied" } },
			late: { status: refused, body: { error: "expired_token" } },
			"no plan": {
				status: 403,
				body: { error: "forbidden", error_description: SECRET },
			},
			broken: { status: 503, body: { error: SECRET } },
			waiting: { status: refused, body: { error: "authorization_pending" } },
		})[way];

const code =
	(user_code: string, uri: string, complete?: string): StandIn =>
	(way) => ({
		body: {
			device_code: way,
			user_code,
			verification_uri: uri,
			...(complete ? { verification_uri_complete: complete } : {}),
			expires_in: 900,
			interval: 1,
		},
	});

/** The way is what the bearer of the request is called. */
const bearer = (request: Request) =>
	request.headers.get("authorization")?.replace("Bearer ", "") as Way;

const SERVICES: Readonly<
	Record<
		string,
		{ url: string; code: string; answers: Record<string, StandIn> }
	>
> = {
	"github-copilot": {
		url: "https://github.com/login/device",
		code: "GHUB-1234",
		answers: {
			"POST https://github.com/login/device/code": code(
				"GHUB-1234",
				"https://github.com/login/device",
			),
			// GitHub says why with a 200, and learns of the plan only when Copilot is asked for its token
			"POST https://github.com/login/oauth/access_token": (way) =>
				way === "no plan"
					? { body: { access_token: way } }
					: token({ access_token: way }, 200)(way, new Request("http://x")),
			"GET https://api.github.com/copilot_internal/v2/token": (_, request) =>
				bearer(request) === "yes"
					? {
							body: {
								token: "tid=1;proxy-ep=proxy.business.githubcopilot.com;",
								expires_at: NEVER,
							},
						}
					: { status: 403, body: { message: SECRET } },
			// the account's own address
			"GET https://api.business.githubcopilot.com/models": () => ({
				body: {
					data: [
						{
							id: "gpt-6-sol",
							model_picker_enabled: true,
							policy: { state: modelsOff ? "disabled" : "enabled" },
						},
						{
							id: NEW_MODEL,
							model_picker_enabled: true,
							policy: { state: modelsOff ? "disabled" : "unconfigured" },
						},
					],
				},
			}),
			[`POST https://api.business.githubcopilot.com/models/${NEW_MODEL}/policy`]:
				() => ({ body: {} }),
		},
	},
	xai: {
		url: "https://accounts.x.ai/oauth2/device?user_code=XAI1-2345",
		code: "XAI1-2345",
		answers: {
			"POST https://auth.x.ai/oauth2/device/code": code(
				"XAI1-2345",
				"https://accounts.x.ai/oauth2/device",
				"https://accounts.x.ai/oauth2/device?user_code=XAI1-2345",
			),
			"POST https://auth.x.ai/oauth2/token": token({
				access_token: "a",
				refresh_token: "r",
				expires_in: 3600,
			}),
		},
	},
	"kimi-coding": {
		url: "https://www.kimi.com/code/authorize_device?user_code=KIMI-3456",
		code: "KIMI-3456",
		answers: {
			"POST https://auth.kimi.com/api/oauth/device_authorization": code(
				"KIMI-3456",
				"https://www.kimi.com/code/authorize_device",
				"https://www.kimi.com/code/authorize_device?user_code=KIMI-3456",
			),
			"POST https://auth.kimi.com/api/oauth/token": token({
				access_token: "a",
				refresh_token: "r",
				expires_in: 3600,
			}),
		},
	},
	meta: {
		url: "https://auth.meta.com/oauth/device/?code=META-4567",
		code: "META-4567",
		answers: {
			"POST https://auth.meta.com/oidc/device/authorization/": code(
				"META-4567",
				"https://auth.meta.com/oauth/device/",
				"https://auth.meta.com/oauth/device/?code=META-4567",
			),
			// Meta signs anybody in, and says later whether there is a plan
			"POST https://auth.meta.com/oidc/device/token/": (way, request) =>
				way === "no plan"
					? { body: { access_token: way } }
					: token({ access_token: way })(way, request),
			"POST https://api.meta.ai/muse-code/key": (_, request) => ({
				body:
					bearer(request) === "yes"
						? { api_key: "k" }
						: { action_url: `https://www.meta.ai/setup?t=${SECRET}` },
			}),
		},
	},
};
const IDS = Object.keys(SERVICES);

/** The GitHub of a company, whose accounts are not on github.com. */
const COMPANY: Record<string, StandIn> = {
	"POST https://company.ghe.com/login/device/code": code(
		"COMP-5678",
		"https://company.ghe.com/login/device",
	),
	"POST https://company.ghe.com/login/oauth/access_token": (way) => ({
		body: { access_token: way },
	}),
	"GET https://api.company.ghe.com/copilot_internal/v2/token": () => ({
		body: { token: "tid=1;", expires_at: NEVER },
	}),
	"GET https://copilot-api.company.ghe.com/models": () => ({
		body: {
			data: [
				{
					id: "gpt-6-sol",
					model_picker_enabled: true,
					policy: { state: "enabled" },
				},
			],
		},
	}),
};

const ANSWERS = Object.assign(
	{ ...COMPANY },
	...Object.values(SERVICES).map((service) => service.answers),
) as Record<string, StandIn>;

/** The way of the sign-in that starts now. */
let next: Way = "yes";
/** Set: no sign-in starts, the service answers this. */
let down: number | undefined;
const asked: string[] = [];
const realFetch = globalThis.fetch;
const realDir = process.env.PI_CODING_AGENT_DIR;
const dir = mkdtempSync(join(tmpdir(), "fc-sign-in-services-"));

beforeAll(() => {
	process.env.PI_CODING_AGENT_DIR = dir;
	globalThis.fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			const name = `${request.method} ${request.url}`;
			asked.push(name);
			const answer = ANSWERS[name];
			if (!answer) throw new Error(`no stand-in for ${name}`);
			if (down) return Response.json({ error: SECRET }, { status: down });
			const form = new URLSearchParams(await request.clone().text());
			const way = (form.get("device_code") ?? next) as Way;
			const { status = 200, body } = answer(way, request);
			return Response.json(body, { status });
		},
		{ preconnect: realFetch.preconnect },
	);
});
afterAll(() => {
	globalThis.fetch = realFetch;
	if (realDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = realDir;
	rmSync(dir, { recursive: true, force: true });
});

const NO_MODELS_JSON = join(dir, "models.json");
/** A sign-in of its own, on a runtime of its own whose credentials stay in memory. */
async function signInTo(id: string, way: Way) {
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const signIn = new PiSignIn(
		piLogin(async () => runtime),
		() => {},
		(provider) => refuseOtherAddress(runtime, provider, NO_MODELS_JSON),
	);
	next = way;
	return { runtime, signIn, attempt: await signIn.start(id) };
}
type Run = Awaited<ReturnType<typeof signInTo>>;
/** What the connection list says GitHub Copilot's account can use. */
const copilotModels = async (runtime: ModelRuntime | undefined) =>
	runtime &&
	(await providerSummary(runtime, NO_MODELS_JSON))
		.find((p) => p.id === "github-copilot")
		?.models.map((model) => model.id)
		.sort();
/** Starts one after another, since each start takes its way, and lets them go on together. */
async function together(ways: readonly (readonly [string, Way])[]) {
	const runs: Run[] = [];
	for (const [id, way] of ways) runs.push(await signInTo(id, way));
	return runs;
}

test("the services here are all that the daemon signs in to with a code", () => {
	expect(["openai", ...IDS]).toEqual([...SIGN_IN_PROVIDERS]);
});

test("each one gives its address and its code, and the person's yes is a subscription", async () => {
	const runs = await together(IDS.map((id) => [id, "yes"]));
	expect(runs.map((run) => run.attempt.asks)).toEqual(
		Object.values(SERVICES).map(({ url, code }) => ({ url, code })),
	);
	await Promise.all(runs.map((run) => run.attempt.done));
	for (const { runtime, signIn, attempt } of runs) {
		expect([attempt.provider, attempt.error, attempt.status]).toEqual([
			attempt.provider,
			undefined,
			"connected",
		]);
		const listed = (await providerSummary(runtime, NO_MODELS_JSON)).find(
			(p) => p.id === attempt.provider,
		);
		expect(listed).toMatchObject({
			configured: true,
			auth_kind: "subscription",
			connect: ["sign_in", "api_key"],
		});
		// an account's own address is not one the person changed: signing in again is not refused
		expect(listed?.customized).toBeUndefined();
		next = "waiting";
		await signIn.start(attempt.provider);
		await signIn.dispose();
	}
	// GitHub's own site was asked, not a company's, and the model that was not on yet is on
	expect(await copilotModels(runs[0]?.runtime)).toEqual([
		NEW_MODEL,
		"gpt-6-sol",
	]);
});

test("an account whose organization turned every model off is connected and lists none", async () => {
	modelsOff = true;
	try {
		const { attempt, runtime } = await signInTo("github-copilot", "yes");
		await attempt.done;
		expect(attempt.status).toBe("connected");
		expect(await copilotModels(runtime)).toEqual([]);
	} finally {
		modelsOff = false;
	}
});

test("an account of a company's GitHub is signed in to again at that company", async () => {
	const file = join(dir, "auth.json");
	const stored = (entry: object) =>
		writeFileSync(file, JSON.stringify({ "github-copilot": entry }));
	try {
		for (const entry of [
			{ type: "oauth" },
			{ type: "oauth", enterpriseUrl: "" },
			{ type: "oauth", enterpriseUrl: 7 },
		]) {
			stored(entry);
			expect(copilotDomain(file)).toBeUndefined();
		}
		stored({ type: "oauth", enterpriseUrl: "company.ghe.com" });
		const before = asked.length;
		const { attempt, runtime } = await signInTo("github-copilot", "yes");
		expect(attempt.asks).toEqual({
			url: "https://company.ghe.com/login/device",
			code: "COMP-5678",
		});
		await attempt.done;
		expect(attempt.status).toBe("connected");
		expect(await copilotModels(runtime)).toEqual(["gpt-6-sol"]);
		expect([...new Set(asked.slice(before))].sort()).toEqual(
			Object.keys(COMPANY).sort(),
		);
	} finally {
		rmSync(file, { force: true });
	}
});

test("each one that ends otherwise says why, in our words", async () => {
	const REFUSED = {
		code: "sign_in_refused",
		message: "로그인 화면에서 연결을 허용하지 않았습니다.",
	};
	const LATE = {
		code: "sign_in_timeout",
		message: "로그인 코드의 사용 시간이 지났습니다. 다시 시도하세요.",
	};
	const NO_PLAN = {
		code: "sign_in_failed",
		message:
			"이 계정으로는 모델을 쓸 권한을 받지 못했습니다(HTTP 403). 이 서비스의 구독과 조직 설정을 확인한 뒤 다시 시도하세요.",
	};
	/** Meta says it without an error, and where the person can go. */
	const SET_UP = {
		code: "sign_in_failed",
		message:
			"Meta에서 계정 설정을 마쳐야 모델을 쓸 수 있습니다. https://www.meta.ai/setup에서 마친 뒤 다시 시도하세요.",
	};
	const BROKEN = {
		code: "sign_in_failed",
		message: "로그인을 마치지 못했습니다(HTTP 503). 다시 시도하세요.",
	};
	const ways = IDS.flatMap((id) =>
		(["no", "late", "no plan", "broken"] as const).map(
			(way) => [id, way] as const,
		),
	);
	const runs = await together(ways);
	await Promise.all(runs.map((run) => run.attempt.done));
	expect(
		runs.map(({ attempt }, i) => [...(ways[i] ?? []), attempt.error]),
	).toEqual(
		ways.map(([id, way]) => [
			id,
			way,
			{
				no: REFUSED,
				late: LATE,
				"no plan": id === "meta" ? SET_UP : NO_PLAN,
				broken: BROKEN,
			}[way],
		]),
	);
	for (const { runtime, attempt } of runs) {
		expect(JSON.stringify(attempt)).not.toContain(SECRET);
		expect(runtime.isUsingOAuth(attempt.provider)).toBe(false);
	}
});

test("a cancel ends each one at once, and nothing is asked after it", async () => {
	const runs = await together(IDS.map((id) => [id, "waiting"]));
	const before = performance.now();
	for (const { signIn, attempt } of runs) {
		await signIn.cancel();
		expect(attempt).toMatchObject({ status: "canceled", asks: undefined });
	}
	expect(performance.now() - before).toBeLessThan(500);
	const count = asked.length;
	await Bun.sleep(1_100);
	expect(asked.length).toBe(count);
});

test("a service that does not answer the start is told at once, without its words", async () => {
	down = 503;
	try {
		for (const id of IDS) {
			const error = await signInTo(id, "yes").then(
				() => undefined,
				(e: unknown) => e,
			);
			if (!(error instanceof ApiError)) throw error;
			expect(error).toMatchObject({
				status: 502,
				body: {
					code: "sign_in_failed",
					message: "로그인을 마치지 못했습니다(HTTP 503). 다시 시도하세요.",
				},
			});
		}
	} finally {
		down = undefined;
	}
});
