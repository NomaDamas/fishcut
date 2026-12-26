// An account sign-in the daemon runs for a Pi provider (#2590), one attempt at a time. The last attempt stays readable
// after it ended, so the screen and the CLI learn how it went by asking again.
//
// Whoever has the address an attempt opens, or the code a service gives with it (#2794), could finish the sign-in with an
// account of their own. Both leave this module in two ways only: to a caller on the Unix socket, and to the person's
// default browser, which the daemon opens itself when a window asks (as publishing does, guard.ts). Nothing here logs
// them, and a failure says one of the sentences below, never the words of Pi or of the service.
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { join } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { programCliName, terminalMenuNote } from "@fishcut/core/addons";
import type { PiAgentSignIn } from "@fishcut/core/agent";
import { systemCause } from "@fishcut/core/protocol/failure";
import { ApiError, apiError, badParams } from "./errors.ts";
import { openInBrowser } from "./open-in-browser.ts";
import { SIGN_IN_PROVIDERS, shippedProviders } from "./pi-provider-connect.ts";
import { copilotDomain } from "./pi-provider-registry.ts";
import { type CodePage, codePage } from "./pi-sign-in-page.ts";
import { parseBody } from "./route-io.ts";

const SIGN_IN_MS = 10 * 60_000;
/** Where Pi's `openai` sign-in listens for the browser to come back. OpenAI knows this port, so no other one will do. */
const CALLBACK_PORT = 1455;
/**
 * Runs one account sign-in: gives the address to open, and the code when the service gave one, then resolves once the
 * credential is stored. An abort rejects it. It settles only when its callback server, if it has one, is closed,
 * because the next attempt needs the same port.
 */
export type PiSignInLogin = (attempt: {
	readonly provider: string;
	readonly signal: AbortSignal;
	readonly onAddress: (url: string, code?: string) => void;
}) => Promise<void>;

type Failure = NonNullable<PiAgentSignIn["error"]>;
type Ending = { status: "canceled" } | { status: "failed"; error: Failure };

interface Attempt {
	readonly id: string;
	readonly provider: string;
	expiresAt: string;
	timer?: ReturnType<typeof setTimeout>;
	readonly abort: AbortController;
	status: PiAgentSignIn["status"];
	/** Only while it waits: the address to open, and the code the service gave with it. */
	asks?: {
		readonly url: string;
		readonly code?: string;
		/** Where the person reads a code to type, once a window asked for it. */
		page?: CodePage;
		/** The daemon opened it in the default browser. */
		opened?: true;
	};
	error?: Failure;
	/** Why it is being given up. Written before the abort: the login then only says that it was aborted. */
	ending?: Ending;
	/** Settles when the login has ended and its port is free. Never rejects. */
	done: Promise<void>;
}

const CANCELED: Ending = { status: "canceled" };
const TIMED_OUT: Ending = {
	status: "failed",
	error: {
		code: "sign_in_timeout",
		message: "10분 안에 로그인을 마치지 않아 중단했습니다. 다시 시도하세요.",
	},
};

// What pi-ai 1.5.2 says when a sign-in ends (dist/auth/oauth). The service's own text can only follow these words, so
// each pattern starts at the beginning. The tests run Pi's sign-ins against stand-ins of the services.
/** The person said no. */
const REFUSED =
	/^(?:ChatGPT authorization failed: access_denied\b|Device flow failed: access_denied\b|xAI device authorization was denied$|(?:Kimi Code|Meta) login was denied\.$)/;
/** The code was not used in time. */
const EXPIRED =
	/^(?:Device flow failed: expired_token\b|Device flow timed out\b|xAI device code expired$|(?:Kimi Code|Meta) device authorization expired\b)/;
/** The account has no plan with models, or has them switched off. */
const NO_MODELS =
	/^(?:OpenAI OAuth grant did not include\b|Meta did not issue an API key\b)/;
/** The account has to be set up at Meta first. */
const SET_UP = /^Meta did not issue an API key\. Complete setup at (\S+)$/;
/** An answer that was an error, by its HTTP status. */
const STATUS =
	/^(?:[^:]*?(?:failed \(|\(HTTP |\(status |with status ))?([45]\d\d)\b/;

/** Where Meta sends the person to set the account up: a page of its own, without what follows the path. */
function setUpAt(said: string): string | undefined {
	const address = SET_UP.exec(said)?.[1];
	if (!address || !URL.canParse(address)) return;
	const { protocol, hostname, origin, pathname } = new URL(address);
	const own =
		protocol === "https:" && /(?:^|\.)meta\.(?:ai|com)$/.test(hostname);
	return own ? origin + pathname : undefined;
}

/**
 * Why Pi's sign-in failed, in our words: its own can quote what the service answered. `asked`: the person had an address
 * already, so a refusal after that is about their account.
 */
function failureOf(error: unknown, asked: boolean): Failure {
	if (error instanceof ApiError)
		return { code: error.body.code, message: error.body.message };
	const said = error instanceof Error ? error.message : "";
	if (/^Port \d+ is in use/.test(said))
		return {
			code: "sign_in_port_busy",
			message: `로그인에 쓰는 포트(${CALLBACK_PORT})를 다른 프로그램이 쓰고 있습니다. Codex CLI나 Pi에서 하던 로그인을 마치거나 취소한 뒤 다시 시도하세요.`,
		};
	if (REFUSED.test(said))
		return {
			code: "sign_in_refused",
			message: "로그인 화면에서 연결을 허용하지 않았습니다.",
		};
	if (EXPIRED.test(said))
		return {
			code: "sign_in_timeout",
			message: "로그인 코드의 사용 시간이 지났습니다. 다시 시도하세요.",
		};
	const page = setUpAt(said);
	if (page)
		return {
			code: "sign_in_failed",
			message: `Meta에서 계정 설정을 마쳐야 모델을 쓸 수 있습니다. ${page}에서 마친 뒤 다시 시도하세요.`,
		};
	const status = STATUS.exec(said)?.[1];
	const cause = status ? `HTTP ${status}` : systemCause(error);
	const why = cause ? `(${cause})` : "";
	if (
		NO_MODELS.test(said) ||
		(asked && status && ["401", "403", "404"].includes(status))
	)
		return {
			code: "sign_in_failed",
			message: `이 계정으로는 모델을 쓸 권한을 받지 못했습니다${why}. 이 서비스의 구독과 조직 설정을 확인한 뒤 다시 시도하세요.`,
		};
	return {
		code: "sign_in_failed",
		message: `로그인을 마치지 못했습니다${why}. 다시 시도하세요.`,
	};
}

export class PiSignIn {
	#attempt?: Attempt;
	/** Starts and cancels run in the order they came, so two of them never share the callback port. */
	#queue: Promise<unknown> = Promise.resolve();
	#closed = false;

	constructor(
		private readonly login: PiSignInLogin,
		/** Pi stored a credential: what was read from its files before is out of date. */
		private readonly stored: () => void,
		/** Throws why a provider on the list cannot be signed in to now. Asked before anything opens. */
		private readonly allowed: (provider: string) => Promise<void>,
		private readonly timeoutMs = SIGN_IN_MS,
	) {}

	/** The last attempt, also after it ended. */
	get last(): Attempt | undefined {
		return this.#attempt;
	}

	/**
	 * Starts an attempt and resolves when it has an address. One of the same provider that still waits goes on instead, with
	 * the address and the code it has: the service takes a code until it runs out, so the person may finish on a page they
	 * opened before. One of another provider is given up.
	 */
	async start(provider: unknown): Promise<Attempt> {
		if (typeof provider !== "string" || !provider)
			throw badParams("provider에 연결할 공급자 ID를 지정하세요.");
		if (!SIGN_IN_PROVIDERS.has(provider))
			throw apiError(
				400,
				"agent_sign_in_unsupported",
				`이 공급자는 Fishcut에서 계정 로그인으로 연결할 수 없습니다(가능한 공급자: ${[...SIGN_IN_PROVIDERS].join(", ")}). API 키로 연결하세요. Pi에서 이미 로그인한 연결은 그대로 쓸 수 있습니다.`,
			);
		return this.#next(() => this.#start(provider));
	}

	/** Gives up the waiting attempt, and one whose start was asked before this. */
	cancel(): Promise<Attempt | undefined> {
		void this.giveUp(this.#attempt);
		return this.#next(async () => {
			await this.giveUp(this.#attempt);
			return this.#attempt;
		});
	}

	/**
	 * Ends an attempt that still waits; one that ended is left as it is. When Pi stored the credential just before the
	 * abort, the attempt ends as connected, because the connection is there.
	 */
	async giveUp(
		attempt: Attempt | undefined,
		ending: Ending = CANCELED,
	): Promise<void> {
		if (attempt?.status !== "waiting") return;
		attempt.ending ??= ending;
		attempt.asks = undefined;
		attempt.abort.abort();
		await attempt.done;
	}

	async dispose(): Promise<void> {
		this.#closed = true;
		await this.cancel();
	}

	#next<T>(task: () => Promise<T>): Promise<T> {
		const result = this.#queue.then(task);
		this.#queue = result.catch(() => {});
		return result;
	}

	async #start(provider: string): Promise<Attempt> {
		const before = this.#attempt;
		const refused = await this.allowed(provider).then(
			() => undefined,
			(error: unknown) => ({ error }),
		);
		if (!refused && before?.provider === provider && before.asks) {
			this.#giveTime(before);
			return before;
		}
		await this.giveUp(before);
		if (refused) throw refused.error;
		if (this.#closed)
			throw apiError(503, "pi_agent_stopped", "Pi 에이전트가 종료 중입니다.");
		const attempt: Attempt = {
			id: randomUUID(),
			provider,
			expiresAt: "",
			abort: new AbortController(),
			status: "waiting",
			done: Promise.resolve(),
		};
		this.#giveTime(attempt);
		this.#attempt = attempt;
		await new Promise<void>((ready) => {
			attempt.done = this.#run(attempt, ready).finally(ready);
		});
		// there was nothing to open: the caller learns why at once, and the attempt keeps the same words
		if (attempt.error)
			throw apiError(
				attempt.error.code === "sign_in_port_busy" ? 409 : 502,
				attempt.error.code,
				attempt.error.message,
			);
		return attempt;
	}

	/** The person has the whole time from now on, also when they open its page again. */
	#giveTime(attempt: Attempt): void {
		clearTimeout(attempt.timer);
		attempt.expiresAt = new Date(Date.now() + this.timeoutMs).toISOString();
		attempt.timer = setTimeout(
			() => void this.giveUp(attempt, TIMED_OUT),
			this.timeoutMs,
		);
	}

	async #run(attempt: Attempt, ready: () => void): Promise<void> {
		let asked = false;
		try {
			await this.login({
				provider: attempt.provider,
				signal: attempt.abort.signal,
				onAddress: (url, code) => {
					asked = true;
					if (!attempt.ending) attempt.asks = { url, ...(code && { code }) };
					ready();
				},
			});
			this.stored();
			attempt.status = "connected";
		} catch (error) {
			Object.assign(
				attempt,
				attempt.ending ?? { status: "failed", error: failureOf(error, asked) },
			);
		} finally {
			clearTimeout(attempt.timer);
			attempt.asks = undefined;
		}
	}
}

/** Whether the person has to type the code. An address that holds it fills it in. */
const typed = (asks: Attempt["asks"]) =>
	asks?.code !== undefined && !asks.url.includes(asks.code);

/** An attempt as a caller may read it. The address and the code are for the Unix socket alone. */
function view(attempt: Attempt, withAddress: boolean): PiAgentSignIn {
	const { id, provider, status, asks, error, expiresAt } = attempt;
	return {
		id,
		provider,
		status,
		...(withAddress && asks
			? { url: asks.url, ...(asks.code && { user_code: asks.code }) }
			: {}),
		...(typed(asks) ? { needs_code: true as const } : {}),
		...(asks?.opened ? { opened: true as const } : {}),
		...(error ? { error } : {}),
		expires_at: expiresAt,
	};
}

/** `GET`, `POST` and `DELETE /api/agent/sign-in` for the socket (`local`) or a window on this computer (routes.ts). */
export async function signInRoute(
	req: Request,
	signIn: PiSignIn,
	local: boolean,
): Promise<Response> {
	const reply = (attempt: Attempt | undefined) =>
		Response.json(
			{ ok: true, sign_in: attempt ? view(attempt, local) : null },
			{ headers: { "cache-control": "no-store" } },
		);
	if (req.method === "GET") return reply(signIn.last);
	if (req.method === "DELETE") return reply(await signIn.cancel());
	const attempt = await signIn.start((await parseBody(req, 1024)).provider);
	const { provider, asks } = attempt;
	if (local || !asks) return reply(attempt);
	const service = (await shippedProviders()).get(provider)?.name ?? provider;
	if (asks.code && typed(asks) && !asks.page) {
		asks.page = codePage({ service, code: asks.code, url: asks.url });
		void attempt.done.then(asks.page.close);
	}
	const opened = await openInBrowser(asks.page?.url ?? asks.url);
	if (opened === true) {
		asks.opened = true;
		return reply(attempt);
	}
	await signIn.giveUp(attempt);
	const command = `${programCliName()} agent providers login ${provider}`;
	throw apiError(
		502,
		"open_failed",
		`브라우저를 열지 못했습니다(${opened}). 터미널에서 \`${command}\`를 실행하고 나오는 주소를 여세요.${terminalMenuNote()}`,
		{ next: ["agent", "providers", "login", provider] },
	);
}

/** Pi's own sign-in, on the runtime Fishcut's conversations use. */
export function piLogin(runtime: () => Promise<ModelRuntime>): PiSignInLogin {
	return async ({ provider, signal, onAddress }) => {
		const pi = await import("@earendil-works/pi-coding-agent");
		// Pi's ID of this installation, the one its CLI uses. A first ID changes settings.json, and the host reads its
		// runtime again after that, so the ID is on disk before the runtime is asked for.
		const settings = pi.SettingsManager.create("/", pi.getAgentDir(), {
			projectTrusted: false,
		});
		const device = settings.getOrCreateDeviceId();
		await settings.flush();
		/**
		 * What Pi asks before it has an address: GitHub Copilot's wants the domain of a company's GitHub, and empty is
		 * github.com. All later requests go to that domain, so none is taken from the caller. An account that was signed in to
		 * at a company in Pi stays there when it is signed in to again.
		 */
		const opening = () =>
			provider === "github-copilot"
				? (copilotDomain(join(pi.getAgentDir(), "auth.json")) ?? "")
				: undefined;
		try {
			const models = await runtime();
			await models.login(
				provider,
				"oauth",
				{
					signal,
					notify: (event) => {
						if (event.type === "auth_url") onAddress(event.url);
						if (event.type === "device_code")
							onAddress(event.verificationUri, event.userCode);
					},
					prompt: async (question) =>
						(question.type === "text" ? opening() : undefined) ??
						unanswered(question.signal ?? signal),
				},
				{ getDeviceId: () => device, agentName: "Fishcut" },
			);
		} catch (error) {
			// the credential is stored, only this runtime could not read it back; the host makes a new runtime
			if (!(error instanceof pi.CredentialSynchronizationError)) throw error;
		} finally {
			if (signal.aborted && provider === "openai") await callbackPortFree();
		}
	};
}

/** Pi asks for the address the browser came back to as well. Nobody pastes it here: the callback server answers. */
function unanswered(signal: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		const withdrawn = () => reject(new Error("the question was withdrawn"));
		if (signal.aborted) withdrawn();
		else signal.addEventListener("abort", withdrawn, { once: true });
	});
}

/**
 * After an abort Pi stops waiting before its callback server has closed. This waits for the port, and not long: when
 * another program holds it, the next attempt says so. It asks by connecting, since a listener of our own could take the
 * port from that program.
 */
async function callbackPortFree(): Promise<void> {
	const until = Date.now() + 2_000;
	while (Date.now() < until && (await listening(CALLBACK_PORT)))
		await Bun.sleep(20);
}

function listening(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = connect({ host: "127.0.0.1", port });
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});
}
