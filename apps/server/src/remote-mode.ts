// The remote mode of the daemon (#1637): the public Origin a phone opens, the host the port binds and the port the
// Tailscale Serve address points at. They come from `--public-url`/`$FISHCUT_PUBLIC_URL`, `--host`/`$FISHCUT_HOST`
// and `--port`/`$FISHCUT_PORT`, and they are kept in the data folder (`<data>/remote.json`, mode 0600) by the daemon
// that runs with them, so a restart that names nothing (a plain `stop` and `health`, or a CLI that restarts an idle
// daemon, #1014) brings the same address back (#1812). Only a daemon start writes the file, never a route: it widens
// who the port lets in without a token.
//   - a value that is given wins (flag, then environment) and is the one kept next;
//   - an empty public URL (`FISHCUT_PUBLIC_URL=` or `--public-url ""`) is the way back to local mode: the file is
//     removed by that start, and the next plain start stays local;
//   - what is not given comes from the file, as long as some public URL is in effect.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { safeDiagnostic } from "./errors.ts";
import { atomicWriteFile } from "./storage.ts";

export const REMOTE_FILE = "remote.json";
export const REMOTE_SCHEMA = "fishcut.remote-mode";
export const DEFAULT_HOST = "127.0.0.1";

/** What a remote-mode daemon ran with: all three belong together, the URL means nothing without the fixed port. */
export interface RemoteMode {
	readonly public_url: string;
	readonly host: string;
	readonly port: number;
}

/** The start values as the flags and the environment give them; `undefined` is "not given", `""` is a given empty. */
export interface GivenAddress {
	readonly host?: string | undefined;
	readonly port?: string | undefined;
	readonly publicUrl?: string | undefined;
}

export interface StartAddress {
	readonly host: string;
	readonly port: number;
	readonly publicUrl: string | undefined;
	/** The public URL came from the file, not from this start. */
	readonly inherited: boolean;
}

/** A browser origin: http(s), no credentials, path, query or fragment. Throws with the value in the message. */
export function parsePublicOrigin(value: string | undefined): URL | undefined {
	if (!value) return undefined;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`publicUrl must be an http(s) origin, got "${value}"`);
	}
	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		url.username ||
		url.password ||
		url.pathname !== "/" ||
		url.search ||
		url.hash
	)
		throw new Error(`publicUrl must be an http(s) origin, got "${value}"`);
	return url;
}

/** The address a start runs with: what is given, then what the last remote start kept, then local defaults. */
export function resolveStartAddress(
	given: GivenAddress,
	saved: RemoteMode | undefined,
): StartAddress {
	const publicUrl =
		given.publicUrl === "" ? undefined : (given.publicUrl ?? saved?.public_url);
	// the kept host and port belong to the kept remote mode: they apply only while a public URL is in effect
	const kept = publicUrl === undefined ? undefined : saved;
	return {
		host: given.host ?? kept?.host ?? DEFAULT_HOST,
		port: given.port !== undefined ? Number(given.port) : (kept?.port ?? 0),
		publicUrl,
		inherited: publicUrl !== undefined && given.publicUrl === undefined,
	};
}

/**
 * The remote mode the last remote start kept, or undefined: no file, or one that is not a remote mode record
 * (a line in the daemon log says so and the daemon starts in local mode).
 */
export function readRemoteMode(dataDir: string): RemoteMode | undefined {
	let text: string;
	try {
		text = readFileSync(join(dataDir, REMOTE_FILE), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		return refuse(`cannot be read (${safeDiagnostic(error)})`);
	}
	let value: { [key: string]: unknown };
	try {
		value = JSON.parse(text) as { [key: string]: unknown };
	} catch {
		return refuse("is not JSON");
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return refuse("is not a JSON object");
	const { public_url, host, port } = value;
	if (typeof public_url !== "string") return refuse("has no public_url");
	let origin: URL | undefined;
	try {
		origin = parsePublicOrigin(public_url);
	} catch {
		return refuse("has a public_url that is not an http(s) origin");
	}
	if (!origin) return refuse("has an empty public_url");
	if (typeof host !== "string" || host === "") return refuse("has no host");
	if (
		typeof port !== "number" ||
		!Number.isInteger(port) ||
		port < 0 ||
		port > 65535
	)
		return refuse("has a port that is not a port");
	return { public_url: origin.origin, host, port };
}

function refuse(why: string): undefined {
	console.error(`${REMOTE_FILE} ${why}; starting in local mode`);
	return undefined;
}

/** Keep the mode this daemon runs with; local mode (undefined) removes the file. A failure is logged, never thrown. */
export function writeRemoteMode(
	dataDir: string,
	mode: RemoteMode | undefined,
): void {
	const file = join(dataDir, REMOTE_FILE);
	try {
		if (mode)
			atomicWriteFile(
				file,
				`${JSON.stringify({ schema: REMOTE_SCHEMA, ...mode }, null, 2)}\n`,
				0o600,
			);
		else rmSync(file, { force: true });
	} catch (error) {
		console.error(`${REMOTE_FILE} could not be updated`, {
			error: safeDiagnostic(error),
		});
	}
}
