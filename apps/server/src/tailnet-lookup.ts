// Who is on the other end of a tailnet request (#2155): the Tailscale CLI answers two questions for the remote address's
// AI 작업실. `owner()` is the login that owns this Mac's node (`status --json`, `Self.UserID` -> `User[..].LoginName`),
// `whois(address)` is the node and user at a tailnet address (`whois --json`: `Node.StableID`, `Node.ComputedName`,
// `UserProfile.LoginName`). A lookup that cannot answer throws `TailnetLookupError`, which the caller treats as "not
// verified" (the request is refused); a tailnet that does not know the address answers `undefined`.
//
// The CLI is run, not the LocalAPI socket, because the macOS app has no socket a daemon can open: its binary is the CLI
// too, but it starts the GUI instead (and may wait forever) unless the environment has a `TERM`, so the child always gets
// one (`TERM=dumb` when the daemon has none, as an app launched from the Finder). Answers are kept for a short time and
// asked once at a time per address; the AI switch is never cached here (tailnet-devices.ts).
import { existsSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { safeExternalTail } from "@fishcut/core/providers";

export interface TailnetDevice {
	/** The node's StableID: it survives a new address or a rename. */
	readonly id: string;
	/** The name the tailnet shows for the device (`ComputedName`), for the person who allows it. */
	readonly name: string;
	/** The login of the user who owns the device. */
	readonly login: string;
}

export interface TailnetLookup {
	/** The login that owns this Mac's node, or undefined when the tailnet does not say. */
	owner(): Promise<string | undefined>;
	/** The device at a tailnet address, or undefined when the tailnet does not know the address. */
	whois(address: string): Promise<TailnetDevice | undefined>;
}

export class TailnetLookupError extends Error {}

/** The CLI, in the order a daemon can find it: the override, the PATH, the app bundle, the common package paths. */
export function tailscaleCandidates(
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	const found = [
		env.FISHCUT_TAILSCALE_BIN,
		Bun.which("tailscale"),
		"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
		"/opt/homebrew/bin/tailscale",
		"/usr/local/bin/tailscale",
	];
	return found.filter((p): p is string => typeof p === "string" && p !== "");
}

/**
 * The path the CLI is started by. The macOS app's binary dies at once ("The current bundleIdentifier is unknown to the
 * registry") when it is started through a link such as /usr/local/bin/tailscale, which the PATH of a daemon the app
 * started finds first (#2920), so a link into an app bundle becomes the path inside the bundle. Any other link stays:
 * a combined tailscale binary reads its role from the name it was started by.
 */
function startPath(found: string): string {
	const real = realpathSync(found);
	return real.includes(".app/Contents/MacOS/") ? real : found;
}

/**
 * What the CLI is given: not the daemon's whole environment (it may hold keys), only what finds the user's tailscaled,
 * and always a `TERM`. The macOS app's binary starts the GUI instead of acting as the CLI when none of `TERM`,
 * `TERM_PROGRAM` and `SHLVL` is set (a daemon started from the Finder has none), and it may wait there forever.
 */
export function cliEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	const kept: Record<string, string> = {};
	for (const [key, value] of Object.entries(env))
		if (
			value !== undefined &&
			(["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR"].includes(key) ||
				key.startsWith("TS_") ||
				key.startsWith("TAILSCALE_"))
		)
			kept[key] = value;
	kept.TERM = env.TERM || "dumb";
	return kept;
}

const CLI_TIMEOUT_MS = 4000;
/** How a CLI over the time limit is ended; any other signal is the CLI's own death. */
const TIMEOUT_SIGNAL = "SIGKILL";
/** An answer is kept this long: a device keeps its address, and the next ask is one process away. */
const KEEP_MS = 30_000;
/** A failed ask is kept only to keep a burst of requests from starting a process each. */
const KEEP_FAILED_MS = 3000;
const KEEP_MAX = 64;

const clean = (value: unknown, limit: number): string =>
	typeof value === "string"
		? Array.from(value)
				.filter((c) => c >= " " && c !== "\u007f")
				.join("")
				.trim()
				.slice(0, limit)
		: "";

interface Held<T> {
	readonly at: number;
	failed: boolean;
	readonly value: Promise<T>;
}

/** The most CLI processes at once: a burst of new addresses cannot start more. */
const MAX_RUNNING = 4;

/** The lookup that runs the Tailscale CLI. */
export class TailscaleCli implements TailnetLookup {
	readonly #held = new Map<string, Held<unknown>>();
	#binary: string | undefined;
	#running = 0;

	constructor(
		private readonly options: {
			readonly env?: NodeJS.ProcessEnv;
			readonly now?: () => number;
			readonly timeoutMs?: number;
			/** Where to look for the CLI, in order; default `tailscaleCandidates(env)`. */
			readonly candidates?: () => readonly string[];
		} = {},
	) {}

	get #env(): NodeJS.ProcessEnv {
		return this.options.env ?? process.env;
	}

	#cli(): string {
		if (this.#binary && existsSync(this.#binary)) return this.#binary;
		const candidates =
			this.options.candidates?.() ?? tailscaleCandidates(this.#env);
		const found = candidates.find((p) => existsSync(p));
		if (!found)
			throw new TailnetLookupError(
				"the Tailscale CLI was not found; set FISHCUT_TAILSCALE_BIN to its path",
			);
		this.#binary = startPath(found);
		return this.#binary;
	}

	async #run(
		args: readonly string[],
	): Promise<{ code: number; out: string; err: string }> {
		if (this.#running >= MAX_RUNNING)
			throw new TailnetLookupError("too many Tailscale lookups at once");
		this.#running++;
		try {
			return await this.#spawn(args);
		} finally {
			this.#running--;
		}
	}

	async #spawn(
		args: readonly string[],
	): Promise<{ code: number; out: string; err: string }> {
		const child = Bun.spawn([this.#cli(), ...args], {
			env: cliEnv(this.#env),
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			timeout: this.options.timeoutMs ?? CLI_TIMEOUT_MS,
			killSignal: TIMEOUT_SIGNAL,
		});
		const [out, err] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		const code = await child.exited;
		if (child.signalCode)
			throw new TailnetLookupError(
				child.signalCode === TIMEOUT_SIGNAL
					? "the Tailscale CLI did not answer in time"
					: `the Tailscale CLI died (${child.signalCode})`,
			);
		return { code, out, err };
	}

	/** One answer per key at a time and for a short while; a failure is kept shorter. */
	#once<T>(key: string, ask: () => Promise<T>): Promise<T> {
		const now = (this.options.now ?? Date.now)();
		const held = this.#held.get(key) as Held<T> | undefined;
		if (held && now - held.at < (held.failed ? KEEP_FAILED_MS : KEEP_MS))
			return held.value;
		const entry: Held<T> = {
			at: now,
			failed: false,
			// an answer of "nobody" is kept as short as a failure: a device that has just joined is found soon
			value: ask().then(
				(value) => {
					if (value === undefined) entry.failed = true;
					return value;
				},
				(error) => {
					entry.failed = true;
					throw error;
				},
			),
		};
		// an unread failure must not surface as an unhandled rejection
		entry.value.catch(() => {});
		this.#held.delete(key);
		this.#held.set(key, entry);
		// the oldest entries go first (a Map keeps insertion order)
		while (this.#held.size > KEEP_MAX) {
			const oldest = this.#held.keys().next().value;
			if (oldest === undefined) break;
			this.#held.delete(oldest);
		}
		return entry.value;
	}

	owner(): Promise<string | undefined> {
		return this.#once("owner", async () => {
			const { code, out, err } = await this.#run(["status", "--json"]);
			if (code !== 0)
				throw new TailnetLookupError(
					`the Tailscale CLI could not read status (exit ${code}: ${safeExternalTail(err) || "no output"})`,
				);
			let status: unknown;
			try {
				status = JSON.parse(out);
			} catch {
				throw new TailnetLookupError("the Tailscale CLI status is not JSON");
			}
			const self = (status as { Self?: { UserID?: unknown } } | null)?.Self;
			const users = (
				status as { User?: Record<string, { LoginName?: unknown }> }
			)?.User;
			const id = self?.UserID;
			if (typeof id !== "number" && typeof id !== "string") return undefined;
			const login = clean(users?.[String(id)]?.LoginName, 200);
			return login || undefined;
		});
	}

	whois(address: string): Promise<TailnetDevice | undefined> {
		// only an address is ever put on the command line
		if (isIP(address) === 0)
			return Promise.reject(new TailnetLookupError("not an address"));
		return this.#once(`whois ${address}`, async () => {
			const { code, out } = await this.#run(["whois", "--json", address]);
			// the CLI says "peer not found" with exit 1 for an address outside the tailnet
			if (code !== 0) return undefined;
			let who: {
				Node?: { StableID?: unknown; ComputedName?: unknown; Name?: unknown };
				UserProfile?: { LoginName?: unknown };
			};
			try {
				who = JSON.parse(out);
			} catch {
				throw new TailnetLookupError("the Tailscale CLI whois is not JSON");
			}
			const id = clean(who.Node?.StableID, 100);
			const login = clean(who.UserProfile?.LoginName, 200);
			if (!id || !login) return undefined;
			const name =
				clean(who.Node?.ComputedName, 100) ||
				clean(who.Node?.Name, 200).split(".")[0] ||
				id;
			return { id, name, login };
		});
	}
}
