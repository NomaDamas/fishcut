// The API key routes (glossary 연결 확인), on the port and the socket alike:
//   GET    /api/keys               every key's row: name, label, use, provider page, state, source, check kind, last check
//   PUT    /api/keys/:name         {value}: saves the key into the keychain (service fishcut), then runs its free check once
//                                  when it has one (the row's `last` is the result); the answer is the row
//   DELETE /api/keys/:name         removes the keychain item (a key from an environment variable is refused, 409)
//   POST   /api/keys/:name/check   one free provider call; the answer is the row with `last`
//   POST   /api/keys/check         the same for every saved key that has a free check
// A value comes in once (PUT) and is never in any answer, log or error: the daemon hands it to the key store and the
// rows carry names, sources and check states only.
// PUT and DELETE change which credential the daemon sends the person's content with, and a window cookie is not
// port-scoped (guard.ts), so they answer on the Unix socket ONLY (403 `socket_only`), like the publishing app-secret
// routes. The CLI uses the socket; the desktop window asks its main process, which runs the CLI (apps/desktop/main.cjs);
// a plain browser tab shows the CLI command instead. GET (no values) and POST check (no credential change, one free
// call) stay on the port.
import { programCliName } from "@fishcut/core/addons";
import {
	DEFAULT_KEYCHAIN_SERVICE,
	KEYCHAIN_SERVICE_ENV,
	type KeyService,
	KeyServiceError,
} from "@fishcut/core/providers";
import { apiError } from "./errors.ts";

type Body = { readonly [key: string]: unknown };

const STATUS: { [code in KeyServiceError["code"]]: number } = {
	unknown_key: 404,
	bad_params: 400,
	key_missing: 409,
	key_from_environment: 409,
	keychain_unavailable: 503,
};

/** Throws a key service refusal as the API's error; any other error as it is. */
function refuse(error: unknown): never {
	if (error instanceof KeyServiceError)
		throw apiError(STATUS[error.code], error.code, error.message);
	throw error;
}

function wrap<T>(run: () => T): T {
	try {
		return run();
	} catch (error) {
		return refuse(error);
	}
}

/** Answers the key routes; undefined when the path is not one of them. */
export async function keyRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<Body>,
	keys: KeyService,
	local: boolean,
	env: NodeJS.ProcessEnv = process.env,
): Promise<{ [key: string]: unknown } | undefined> {
	if (parts[0] !== "api" || parts[1] !== "keys") return undefined;
	const name = parts[2] ? decodeURIComponent(parts[2]) : undefined;
	const view = () => ({
		keys: wrap(() => keys.list()),
		keychain_service: env[KEYCHAIN_SERVICE_ENV] || DEFAULT_KEYCHAIN_SERVICE,
	});
	if (method === "GET" && parts.length === 2) return view();
	if (method === "POST" && parts.length === 3 && name === "check") {
		await keys.checkAll().catch(refuse);
		return view();
	}
	if ((method === "PUT" || method === "DELETE") && parts.length === 3 && !local)
		throw apiError(
			403,
			"socket_only",
			`saving or removing a key is only accepted on the Unix socket: use \`${programCliName()} keys set NAME\` (value on stdin) or the desktop app`,
		);
	if (method === "PUT" && parts.length === 3 && name) {
		const b = await body();
		wrap(() => keys.set(name, b.value));
		// a key just registered or replaced is checked at once; a key with no free check just saves (check answers
		// null), and a check that cannot run leaves the row as saved (the person can press 연결 확인)
		try {
			await keys.check(name);
		} catch (error) {
			if (!(error instanceof KeyServiceError)) throw error;
		}
		return { ...view(), key: keys.row(name) };
	}
	if (method === "DELETE" && parts.length === 3 && name) {
		wrap(() => keys.remove(name));
		return { ...view(), key: keys.row(name) };
	}
	if (method === "POST" && parts.length === 4 && parts[3] === "check" && name) {
		wrap(() => keys.row(name));
		await keys.check(name).catch(refuse);
		return { ...view(), key: keys.row(name) };
	}
	return undefined;
}
