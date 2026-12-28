// App clients (glossary 앱 클라이언트): the developer apps Fishcut signs in to the services with. Two sources:
//   - own (glossary 내 앱 클라이언트, the advanced setting): the person's own registered app. The public half (an id) is a
//     setting: an environment variable or `<publishing dir>/apps.json`. The secret half
//     is an API key (providers/keys.ts, names in packages/core/providers/api-keys.json): keychain, else the same-name
//     environment variable.
//   - built-in (glossary 내장 앱 클라이언트): the app Fishcut registered. YouTube's: fishcut.app carries it in its program
//     folder (`built-in-apps.json`, written by apps/desktop/stage.ts from the build's environment, never committed); a
//     source build has none and uses its own (#1120). Instagram's and TikTok's: their secrets live only in the Fishcut auth
//     relay (relay.ts, apps/auth-relay), so every build has them unless FISHCUT_AUTH_RELAY_URL=off (#1121).
// A new connection uses the own app when it is set up, else the built-in one; a connection keeps using the source it was
// made with (Credentials `app`), because a refresh token works only with the client that issued it. Nothing returned or
// listed here holds a secret.

import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROGRAM_ROOT } from "../program-root.ts";
import {
	createKeyReader,
	type KeyReader,
	keySource,
} from "../providers/keys.ts";
import { isMissing, networkWord } from "./http.ts";
import { relayUrl } from "./relay.ts";
import { writeAtomic } from "./store.ts";
import { type AppSource, type Platform, PublishError } from "./types.ts";

export const APPS_FILE = "apps.json";

interface AppSpec {
	/** Setting names (non-secret), with the environment variable that wins over the file. */
	readonly settings: Record<string, string>;
	/** The key name of the secret (a key of api-keys.json). */
	readonly secret: string;
}
export const APP_SPEC: Record<Platform, AppSpec> = {
	youtube: {
		settings: { clientId: "FISHCUT_YOUTUBE_CLIENT_ID" },
		secret: "FISHCUT_YOUTUBE_CLIENT_SECRET",
	},
	instagram: {
		settings: {
			appId: "FISHCUT_INSTAGRAM_APP_ID",
			configId: "FISHCUT_INSTAGRAM_CONFIG_ID",
		},
		secret: "FISHCUT_INSTAGRAM_APP_SECRET",
	},
	tiktok: {
		settings: { clientKey: "FISHCUT_TIKTOK_CLIENT_KEY" },
		secret: "FISHCUT_TIKTOK_CLIENT_SECRET",
	},
};
const ID = /^[\x21-\x7e]{1,256}$/;

export type AppSettings = Partial<Record<Platform, Record<string, string>>>;

/** The built-in app clients' file in the program folder (apps/desktop/stage.ts writes it into fishcut.app only). */
export const BUILT_IN_APPS_FILE = "built-in-apps.json";
/** Points the built-in app clients at another file (tests, and trying a build's file in a checkout). */
export const BUILT_IN_APPS_FILE_ENV = "FISHCUT_BUILT_IN_APPS_FILE";
/**
 * The build's environment variables stage.ts reads for each built-in app client: setting key -> variable. The values go
 * into the packed app only. A Google Desktop client's secret is not confidential (Google: installed apps cannot keep one),
 * it is still never committed.
 */
export const BUILT_IN_BUILD_ENV: Partial<
	Record<Platform, Record<string, string>>
> = {
	youtube: {
		clientId: "FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID",
		clientSecret: "FISHCUT_BUILT_IN_YOUTUBE_CLIENT_SECRET",
	},
};
const GOOGLE_CLIENT_ID = /^\d+-[0-9a-z]+\.apps\.googleusercontent\.com$/;
/** Google's token endpoint wants a Desktop client's secret too, so a built-in YouTube client without one is not ready. */
const BUILT_IN_REQUIRED: Partial<Record<Platform, readonly string[]>> = {
	youtube: ["clientId", "clientSecret"],
};

export type BuiltInApps = Partial<Record<Platform, Record<string, string>>>;

/** Checks one platform's built-in values; undefined when they are usable, else why not (names only, never a value). */
function builtInProblem(
	platform: Platform,
	values: Record<string, unknown> | undefined,
): string | undefined {
	const allowed = BUILT_IN_BUILD_ENV[platform];
	if (!allowed) return `${platform} has no built-in app client`;
	if (!values || typeof values !== "object") return "missing";
	for (const key of BUILT_IN_REQUIRED[platform] ?? [])
		if (typeof values[key] !== "string" || !values[key])
			return `${allowed[key]} is missing`;
	for (const [key, value] of Object.entries(values)) {
		if (!(key in allowed)) return `unknown key "${key}"`;
		if (typeof value !== "string" || !ID.test(value))
			return `${allowed[key]} must be visible characters without spaces`;
	}
	if (platform === "youtube" && !GOOGLE_CLIENT_ID.test(String(values.clientId)))
		return `${allowed.clientId} is not a Google OAuth client id (<number>-<id>.apps.googleusercontent.com)`;
	return undefined;
}

/** The built-in app clients a build's environment gives (stage.ts), and why each missing one is missing. */
export function builtInAppsFromEnv(env: NodeJS.ProcessEnv = process.env): {
	apps: BuiltInApps;
	missing: Partial<Record<Platform, string>>;
} {
	const apps: BuiltInApps = {};
	const missing: Partial<Record<Platform, string>> = {};
	for (const [platform, names] of Object.entries(BUILT_IN_BUILD_ENV) as [
		Platform,
		Record<string, string>,
	][]) {
		const values: Record<string, string> = {};
		for (const [key, name] of Object.entries(names))
			if (env[name]) values[key] = env[name] as string;
		const problem = builtInProblem(platform, values);
		if (problem) missing[platform] = problem;
		else apps[platform] = values;
	}
	return { apps, missing };
}

/** The object a configuration file holds, empty when there is no file or it holds something else. */
function readConfig<T extends object>(
	path: string,
	what: string,
	fix: string,
): T {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : ({} as T);
	} catch (error) {
		if (isMissing(error)) return {} as T;
		throw new PublishError(
			"app_config_unavailable",
			`the ${what} could not be read (${networkWord(error)}); ${fix}`,
		);
	}
}

/** The program folder's built-in app clients; a platform whose values do not check out is left out. */
export function readBuiltInApps(
	root: string = PROGRAM_ROOT,
	env: NodeJS.ProcessEnv = process.env,
): BuiltInApps {
	const parsed = readConfig(
		env[BUILT_IN_APPS_FILE_ENV] || join(root, BUILT_IN_APPS_FILE),
		"built-in publishing app configuration",
		"reinstall or repair the Fishcut app",
	);
	const out: BuiltInApps = {};
	for (const [platform, values] of Object.entries(parsed))
		if (
			platform in BUILT_IN_BUILD_ENV &&
			!builtInProblem(platform as Platform, values as Record<string, unknown>)
		)
			out[platform as Platform] = values as Record<string, string>;
	return out;
}

export function readAppSettings(dir: string): AppSettings {
	return readConfig<AppSettings>(
		join(dir, APPS_FILE),
		"publishing app configuration",
		"repair or remove the apps.json file",
	);
}

/** Saves the non-secret settings of one platform's app (an id). Secrets never come through here. */
export function saveAppSettings(
	dir: string,
	platform: Platform,
	values: Record<string, string>,
): void {
	const allowed = Object.keys(APP_SPEC[platform].settings);
	for (const [k, v] of Object.entries(values)) {
		if (!allowed.includes(k))
			throw new PublishError(
				"bad_params",
				`unknown app setting "${k}" for ${platform}`,
			);
		if (!ID.test(v))
			throw new PublishError(
				"bad_params",
				`app setting "${k}" must be visible characters without spaces`,
			);
	}
	const all = readAppSettings(dir);
	all[platform] = { ...all[platform], ...values };
	writeAppSettings(dir, all);
}

function writeAppSettings(dir: string, all: AppSettings): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeAtomic(join(dir, APPS_FILE), `${JSON.stringify(all, null, 2)}\n`);
}

export interface AppClient {
	readonly source: AppSource;
	readonly settings: Record<string, string>;
	readonly secret: string;
	/** Instagram's and TikTok's built-in app client: the auth relay that holds the secret (no settings, no secret here). */
	readonly relay?: string;
}

/** The person's own app of a platform with its secret, or undefined when an id or the secret is missing. */
function readOwnApp(
	platform: Platform,
	dir: string,
	env: NodeJS.ProcessEnv,
	keys: KeyReader,
): AppClient | undefined {
	const file = readAppSettings(dir)[platform] ?? {};
	const settings: Record<string, string> = {};
	for (const [key, name] of Object.entries(APP_SPEC[platform].settings)) {
		const value = env[name] || file[key];
		if (value) settings[key] = value;
	}
	const secret = keys(APP_SPEC[platform].secret);
	// YouTube's Desktop client may work without a secret (PKCE), the others never do
	if (
		Object.keys(settings).length <
			Object.keys(APP_SPEC[platform].settings).length ||
		(!secret && platform !== "youtube")
	)
		return undefined;
	return { source: "own", settings, secret: secret ?? "" };
}

function readBuiltInApp(
	platform: Platform,
	root: string,
	env: NodeJS.ProcessEnv,
): AppClient | undefined {
	if (platform !== "youtube") {
		const relay = relayUrl(env);
		return relay
			? { source: "built-in", settings: {}, secret: "", relay }
			: undefined;
	}
	const values = readBuiltInApps(root, env)[platform];
	return (
		values && {
			source: "built-in",
			settings: { clientId: values.clientId as string },
			secret: values.clientSecret ?? "",
		}
	);
}

export interface ReadAppOptions {
	readonly env?: NodeJS.ProcessEnv;
	readonly keys?: KeyReader;
	/** The program folder whose built-in app clients count (default PROGRAM_ROOT). */
	readonly root?: string;
	/** Only this source (a connection's own); else the own app when set up, then the built-in one. */
	readonly source?: AppSource;
}

/** The app a platform's calls use, with its secret, or undefined when there is none. Hand it to nothing but a provider. */
export function readApp(
	platform: Platform,
	dir: string,
	options: ReadAppOptions = {},
): AppClient | undefined {
	const env = options.env ?? process.env;
	const root = options.root ?? PROGRAM_ROOT;
	const own = () =>
		readOwnApp(platform, dir, env, options.keys ?? createKeyReader(env));
	if (options.source === "own") return own();
	if (options.source === "built-in") return readBuiltInApp(platform, root, env);
	return own() ?? readBuiltInApp(platform, root, env);
}

export interface AppState {
	readonly platform: Platform;
	/** A new connection can start: the own app is set up, or the build has a built-in one. */
	readonly configured: boolean;
	/** The app a new connection uses (own first), or null when there is none. */
	readonly source: AppSource | null;
	/** The build carries a built-in app client for this platform (fishcut.app; a source build has none). */
	readonly builtIn: boolean;
	/** The own app (advanced setting): every id is set and, but for YouTube, the secret. */
	readonly own: boolean;
	/** Instagram and TikTok: the auth relay the built-in app client signs in through (null when turned off, or YouTube). */
	readonly relay: string | null;
	readonly settings: readonly { name: string; present: boolean }[];
	readonly secret: {
		name: string;
		present: boolean;
		source: "keychain" | "environment" | null;
	};
}

/** Names and presence of an app's parts, for the screen and `publish status`. */
export function appState(
	platform: Platform,
	dir: string,
	env: NodeJS.ProcessEnv = process.env,
	root: string = PROGRAM_ROOT,
): AppState {
	const file = readAppSettings(dir)[platform] ?? {};
	const settings = Object.entries(APP_SPEC[platform].settings).map(
		([key, name]) => ({
			name,
			present: Boolean(env[name] || file[key]),
		}),
	);
	const secretSource = keySource(APP_SPEC[platform].secret, env);
	const own =
		settings.every((s) => s.present) &&
		(secretSource !== null || platform === "youtube");
	const built = readBuiltInApp(platform, root, env);
	const builtIn = built !== undefined;
	return {
		platform,
		configured: own || builtIn,
		source: own ? "own" : builtIn ? "built-in" : null,
		builtIn,
		own,
		relay: built?.relay ?? null,
		settings,
		secret: {
			name: APP_SPEC[platform].secret,
			present: secretSource !== null,
			source: secretSource,
		},
	};
}

/** Forgets the own app's ids of a platform (apps.json); the secret stays in the keychain until `keys remove`. */
export function clearAppSettings(dir: string, platform: Platform): void {
	const all = readAppSettings(dir);
	if (!all[platform]) return;
	delete all[platform];
	writeAppSettings(dir, all);
}

/** Reads the JSON Google Cloud Console downloads for a Desktop client: the id and the secret (undefined when it has no secret). */
export function parseGoogleClientJson(text: string): {
	clientId: string;
	clientSecret?: string;
} {
	let c: { client_id?: unknown; client_secret?: unknown } | undefined;
	try {
		const json = JSON.parse(text);
		c = json?.installed ?? json?.web;
	} catch {
		// not JSON ends like JSON without a client: the sentence below (the text may hold a client secret)
	}
	if (typeof c?.client_id !== "string" || !GOOGLE_CLIENT_ID.test(c.client_id))
		throw new PublishError(
			"bad_params",
			"that file is not a Google OAuth client JSON (no installed.client_id)",
		);
	return {
		clientId: c.client_id,
		...(typeof c.client_secret === "string" && c.client_secret
			? { clientSecret: c.client_secret }
			: {}),
	};
}
