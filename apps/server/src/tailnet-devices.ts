// Which tailnet devices may use the AI 작업실 on the remote address (#2155, docs/decisions.md 2026-12-09), and with it
// the other tailnet rows: a new video, Pi's activity and the 지표 (TAILNET_ROUTES, #2520).
//
// A request that Tailscale Serve vouches for (`tailnetRequest`, remote-access.ts) is checked three more times before
// a tailnet row answers it, in this order, and a request that fails any of them is refused (403) and never reaches Pi:
//   1. The device. Serve puts the client's tailnet address in `X-Forwarded-For` (the same `SrcAddr` it hands to `whois`
//      when it makes `Tailscale-User-Login`), so the address names the device: `whois` gives its StableID and name.
//   2. The login. The device's login must be the login that owns this Mac's node (login pinning), and the header's
//      login must be that same login. `whois` is the proof, the header only has to agree with it.
//   3. The switch. A device starts on (#2249: 1 and 2 already leave only the owner's own devices), and the person can
//      turn it off in Fishcut on the Mac. Turning it off stops the device's running Pi answer (the abort signal below,
//      like a paired phone's switch), and it stays off until the person turns it on again.
// Only a device that passed 1 and 2 is written to `tailnet-devices.json`, so the Mac's list holds the owner's devices
// that reached the remote address and nothing a stranger could add. A lookup that cannot answer refuses; it never
// opens. A process on this Mac can still send both headers itself (docs/decisions.md, 남는 한계, #2156): this narrows
// who the tailnet may be, it does not tell a forged request from Serve's.
import { copyFileSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { truthy } from "@fishcut/core/kernel";
import {
	ApiError,
	apiError,
	badParams,
	errorResponse,
	notFound,
	safeDiagnostic,
} from "./errors.ts";
import { tailnetRequest } from "./remote-access.ts";
import { ok, parseBody } from "./route-io.ts";
import { atomicWriteFile } from "./storage.ts";
import type { TailnetDevice, TailnetLookup } from "./tailnet-lookup.ts";

/** The most devices the Mac keeps; a new one over it replaces the oldest one that is on, or is not recorded. */
const MAX_DEVICES = 100;
/** `last_seen` is written to disk at most this often; a new device or a new name is written at once. */
const LAST_SEEN_WRITE_MS = 60_000;

export interface TailnetDeviceRecord {
	/** The StableID. */
	readonly id: string;
	readonly name: string;
	readonly login: string;
	readonly first_seen: string;
	readonly last_seen: string;
	/** On from the first visit (#2249) until a person turns it off in Fishcut on the Mac. */
	readonly ai_enabled: boolean;
}

interface File {
	schema: 1;
	/**
	 * `false`: an earlier file was damaged, so which devices the person had turned off is lost. A new device then starts
	 * off, in every later run too, until the person turns it on. Absent: a new device starts on (#2249).
	 */
	starts_on?: false;
	devices: TailnetDeviceRecord[];
}

const str = (v: unknown, limit: number): v is string =>
	typeof v === "string" && v.length > 0 && v.length <= limit;

const isRecord = (
	d: Partial<TailnetDeviceRecord> | null,
): d is TailnetDeviceRecord =>
	!!d &&
	str(d.id, 100) &&
	str(d.name, 200) &&
	str(d.login, 200) &&
	str(d.first_seen, 40) &&
	str(d.last_seen, 40) &&
	typeof d.ai_enabled === "boolean";

function parseFile(
	text: string,
): { devices: TailnetDeviceRecord[]; startsOn: boolean } | undefined {
	let file: Partial<File>;
	try {
		file = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (
		file?.schema !== 1 ||
		!Array.isArray(file.devices) ||
		file.devices.length > MAX_DEVICES * 5 ||
		(file.starts_on !== undefined && file.starts_on !== false) ||
		!file.devices.every(isRecord)
	)
		return undefined;
	return {
		devices: file.devices.map(
			({ id, name, login, first_seen, last_seen, ai_enabled }) => ({
				id,
				name,
				login,
				first_seen,
				last_seen,
				ai_enabled,
			}),
		),
		startsOn: file.starts_on !== false,
	};
}

const unwritable = (what: string) =>
	apiError(
		500,
		"tailnet_devices_unwritable",
		`${what} 데이터 폴더의 쓰기 권한을 확인해 주세요.`,
	);

/** The devices of the tailnet that reached the remote address, and which of them may use the AI 작업실. */
export class TailnetDevices {
	readonly #file: string;
	#devices: TailnetDeviceRecord[] = [];
	readonly #access = new Map<string, AbortController>();
	#writtenAt = 0;
	/** Whether a new record starts on; false once the devices the person had turned off could not be read (`starts_on`). */
	#startsOn = true;

	constructor(
		dataDir: string,
		private readonly now: () => number = Date.now,
	) {
		this.#file = join(dataDir, "tailnet-devices.json");
		let text: string;
		try {
			text = readFileSync(this.#file, "utf8");
		} catch (error) {
			// no file yet is the normal start; a file that cannot be read leaves every device off
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				this.#startsOn = false;
				console.error(
					"could not read tailnet-devices.json; every tailnet device is off",
					safeDiagnostic(error),
				);
			}
			return;
		}
		const file = parseFile(text);
		if (file) {
			this.#devices = file.devices;
			this.#startsOn = file.startsOn;
			return;
		}
		// a damaged file is kept for a person to look at. Which devices were off is lost with it, so the new file says
		// that every device starts off, and the person turns on the ones to keep. It is copied, not moved, and the new
		// file replaces it in one step: if that write fails, the damaged file is still here and the next run starts off
		// too, where a missing file would read as a first start (#2262)
		this.#startsOn = false;
		console.error(
			"tailnet-devices.json is damaged; every tailnet device is off",
		);
		try {
			copyFileSync(this.#file, `${this.#file}.damaged`);
			this.#write([]);
		} catch (error) {
			console.error(
				"could not start a new tailnet-devices.json",
				safeDiagnostic(error),
			);
		}
	}

	list(): TailnetDeviceRecord[] {
		return this.#devices
			.map((d) => ({ ...d }))
			.sort((a, b) => b.last_seen.localeCompare(a.last_seen));
	}

	/** Read at the moment of the request: the switch is never kept anywhere else. */
	aiEnabled(id: string): boolean {
		return this.#devices.some((d) => d.id === id && d.ai_enabled);
	}

	/** The signal a device's requests carry; the switch going off aborts it (and the device's Pi answer with it). */
	signal(id: string): AbortSignal {
		let controller = this.#access.get(id);
		if (!controller) {
			controller = new AbortController();
			this.#access.set(id, controller);
		}
		return controller.signal;
	}

	#abort(id: string) {
		this.#access.get(id)?.abort("tailnet_device_off");
		this.#access.delete(id);
	}

	#write(devices: TailnetDeviceRecord[]) {
		atomicWriteFile(
			this.#file,
			`${JSON.stringify(
				{
					schema: 1,
					...(this.#startsOn ? {} : { starts_on: false }),
					devices,
				} satisfies File,
				null,
				2,
			)}\n`,
			0o600,
		);
		this.#writtenAt = this.now();
	}

	/** Write the list; a write that fails goes to the log. Returns whether it is on disk. */
	#written(devices: TailnetDeviceRecord[]): boolean {
		try {
			this.#write(devices);
			return true;
		} catch (error) {
			console.error(
				"could not write tailnet-devices.json",
				safeDiagnostic(error),
			);
			return false;
		}
	}

	/**
	 * A device that passed the device and login checks reached the remote address: record it (a new one is on) and
	 * keep its name and last visit. The disk is written for a new device or name at once and for a visit at most once a
	 * minute; a write that fails loses the record, never the checks.
	 */
	observe(device: TailnetDevice): void {
		const at = new Date(this.now()).toISOString();
		const { id, name, login } = device;
		const known = this.#devices.find((d) => d.id === id);
		let devices = [...this.#devices];
		let write = true;
		if (known) {
			devices = devices.map((d) =>
				d === known ? { ...d, name, login, last_seen: at } : d,
			);
			write =
				known.name !== name ||
				known.login !== login ||
				this.now() - this.#writtenAt >= LAST_SEEN_WRITE_MS;
		} else {
			if (devices.length >= MAX_DEVICES) {
				// the oldest device that is on goes: it is on again at its next visit. One the person turned off is never
				// dropped, because it would come back on
				const oldest = devices
					.filter((d) => d.ai_enabled)
					.sort((a, b) => a.last_seen.localeCompare(b.last_seen))[0];
				if (!oldest) return;
				devices = devices.filter((d) => d !== oldest);
			}
			devices.push({
				id,
				name,
				login,
				first_seen: at,
				last_seen: at,
				ai_enabled: this.#startsOn,
			});
		}
		this.#devices = devices;
		if (write) this.#written(devices);
	}

	/** Turn a device's AI 작업실 on or off. Off takes effect at once and stops what the device is running. */
	setAi(id: string, enabled: boolean): TailnetDeviceRecord {
		const known = this.#devices.find((d) => d.id === id);
		if (!known) throw notFound("이 기기는 이 Mac에 접속한 적이 없습니다.");
		if (known.ai_enabled === enabled) return { ...known };
		const next = { ...known, ai_enabled: enabled };
		const devices = this.#devices.map((d) => (d === known ? next : d));
		if (enabled) {
			// on is kept only if it is written, so a restart cannot lose a switch the person saw turn on
			if (!this.#written(devices))
				throw unwritable("기기 목록을 저장하지 못했습니다.");
			this.#devices = devices;
			return { ...next };
		}
		// off is applied first and always: a write that fails must not leave the device on
		this.#devices = devices;
		this.#abort(id);
		if (!this.#written(devices))
			throw unwritable("기기를 껐지만 기기 목록을 저장하지 못했습니다.");
		return { ...next };
	}

	/**
	 * `GET /api/tailnet-devices` and `PUT /api/tailnet-devices/:id` (`{"ai_enabled": boolean}`). Only the Mac's own
	 * window and the CLI reach it (the daemon refuses it anywhere else), and it is on neither remote list.
	 */
	async manage(req: Request): Promise<Response> {
		try {
			return await this.#manage(req);
		} catch (error) {
			if (error instanceof ApiError) return errorResponse(error);
			console.error("tailnet device request failed", safeDiagnostic(error));
			return errorResponse(
				apiError(
					500,
					"internal",
					"the daemon could not complete this request; check daemon.log and try again",
				),
			);
		}
	}

	async #manage(req: Request): Promise<Response> {
		const { pathname } = new URL(req.url);
		const one = /^\/api\/tailnet-devices\/([^/]+)$/.exec(pathname);
		if (req.method === "GET" && pathname === "/api/tailnet-devices")
			return ok({
				devices: this.list().map((d) => ({
					id: d.id,
					name: d.name,
					first_seen: d.first_seen,
					last_seen: d.last_seen,
					ai_enabled: d.ai_enabled,
				})),
			});
		if (req.method === "PUT" && one?.[1]) {
			const body = await parseBody(req, 1024);
			if (
				typeof body.ai_enabled !== "boolean" ||
				Object.keys(body).length !== 1
			)
				throw badParams("AI 작업실 허용은 true나 false여야 합니다.");
			this.setAi(decodeURIComponent(one[1]), body.ai_enabled);
			return ok({});
		}
		throw notFound("Unknown tailnet device route.");
	}
}

/** A request's proof for the tailnet rows: the device behind it, checked, with the signal its answers carry. */
export interface TailnetGrant {
	readonly device: TailnetDevice;
	/** Aborted when the device's switch goes off. */
	readonly access: AbortSignal;
	/** Throws unless the device may still use the AI 작업실: call it between the steps of a long request. */
	readonly check: () => void;
}

/** What the daemon can say about who is behind a request on the remote address. */
export type TailnetState =
	| "allowed"
	| "device_off"
	| "login_mismatch"
	| "no_identity"
	| "unverified";

type Identity =
	| { readonly state: "verified"; readonly device: TailnetDevice }
	| { readonly state: Exclude<TailnetState, "allowed" | "device_off"> };

/** The header's login: Serve writes a login with characters beyond ASCII as an RFC 2047 word (`=?utf-8?q?...?=`). */
export function loginOfHeader(value: string): string {
	const word = /^=\?utf-8\?([qb])\?(.*)\?=$/i.exec(value.trim());
	if (!word) return value.trim();
	try {
		if (word[1]?.toLowerCase() === "b")
			return Buffer.from(word[2] ?? "", "base64")
				.toString("utf8")
				.trim();
		const bytes: number[] = [];
		const text = word[2] ?? "";
		for (let i = 0; i < text.length; i++) {
			const c = text[i];
			if (c === "_") bytes.push(0x20);
			else if (c === "=") {
				bytes.push(Number.parseInt(text.slice(i + 1, i + 3), 16));
				i += 2;
			} else bytes.push(text.charCodeAt(i));
		}
		return new TextDecoder("utf-8", { fatal: true })
			.decode(Uint8Array.from(bytes))
			.trim();
	} catch {
		return "";
	}
}

const REFUSALS = {
	device_off: [
		"tailnet_device_not_allowed",
		"이 기기는 AI 작업실을 쓸 수 없습니다. Mac의 Fishcut 설정에서 이 기기를 허용해 주세요.",
	],
	login_mismatch: [
		"tailnet_login_not_allowed",
		"이 Mac의 tailnet 로그인과 다른 계정의 기기는 AI 작업실을 쓸 수 없습니다.",
	],
	unverified: [
		"tailnet_unverified",
		"이 기기가 누구의 것인지 Tailscale에서 확인하지 못했습니다. 이 Mac에서 Tailscale이 켜져 있는지 확인해 주세요.",
	],
	no_identity: [
		"tailnet_unverified",
		"같은 tailnet의 기기에서만 AI 작업실을 쓸 수 있습니다.",
	],
} satisfies Record<
	Exclude<TailnetState, "allowed">,
	[code: string, message: string]
>;

/** A fresh error each time: a thrown error carries the stack of where it was made. */
function refusal(state: keyof typeof REFUSALS): ApiError {
	return apiError(403, ...REFUSALS[state]);
}

/** The three checks above, in front of the tailnet rows. */
export class TailnetAccess {
	/** When a lookup failure was last written to the log: a page asks every few seconds, so one line a minute is enough. */
	#loggedAt = 0;

	constructor(
		readonly lookup: TailnetLookup,
		readonly devices: TailnetDevices,
	) {}

	/** Who is behind a request, without asking anyone when the request carries no proof. */
	async identify(req: Request, peer: string | undefined): Promise<Identity> {
		// 1. no proof, no lookup: nothing below runs for a request Serve did not vouch for
		if (!tailnetRequest(req, peer)) return { state: "no_identity" };
		// exactly one address: a list or a name is not what Serve writes (`Set`, not `Add`)
		const forwarded = (req.headers.get("x-forwarded-for") ?? "").trim();
		if (isIP(forwarded) === 0) return { state: "unverified" };
		let owner: string | undefined;
		let device: TailnetDevice | undefined;
		try {
			[owner, device] = await Promise.all([
				this.lookup.owner(),
				this.lookup.whois(forwarded),
			]);
		} catch (error) {
			if (Date.now() - this.#loggedAt >= 60_000) {
				this.#loggedAt = Date.now();
				console.error("tailnet lookup failed", safeDiagnostic(error));
			}
			return { state: "unverified" };
		}
		if (!owner || !device) return { state: "unverified" };
		// the address's login is the proof; the header has to say the same or the request is not Serve's
		const header = loginOfHeader(req.headers.get("tailscale-user-login") ?? "");
		if (header.toLowerCase() !== device.login.toLowerCase())
			return { state: "unverified" };
		if (device.login.toLowerCase() !== owner.toLowerCase())
			return { state: "login_mismatch" };
		this.devices.observe(device);
		return { state: "verified", device };
	}

	/** The proof a tailnet row needs, or the refusal. */
	async grant(
		req: Request,
		peer: string | undefined,
	): Promise<{ grant: TailnetGrant } | { refusal: ApiError }> {
		const who = await this.identify(req, peer);
		if (who.state !== "verified") return { refusal: refusal(who.state) };
		const { device } = who;
		if (!this.devices.aiEnabled(device.id))
			return { refusal: refusal("device_off") };
		const access = this.devices.signal(device.id);
		return {
			grant: {
				device,
				access,
				check: () => {
					if (access.aborted || !this.devices.aiEnabled(device.id))
						throw refusal("device_off");
				},
			},
		};
	}

	/** `GET /api/tailnet/device`: what the remote page reads to know whether it may show the AI 작업실. */
	async status(req: Request, peer: string | undefined): Promise<Response> {
		const who = await this.identify(req, peer);
		const state: TailnetState =
			who.state !== "verified"
				? who.state
				: this.devices.aiEnabled(who.device.id)
					? "allowed"
					: "device_off";
		return Response.json(
			{
				ok: true,
				state,
				...truthy({
					device: who.state === "verified" && { name: who.device.name },
				}),
			},
			{ headers: { "cache-control": "no-store" } },
		);
	}
}
