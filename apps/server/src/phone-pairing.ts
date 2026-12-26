import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defined, truthy } from "@fishcut/core/kernel";
import { withCause } from "@fishcut/core/protocol/failure";
import { importRoute } from "./edit-routes.ts";
import {
	ApiError,
	apiError,
	badParams,
	errorResponse,
	notFound,
	safeDiagnostic,
} from "./errors.ts";
import { fileResponse, webResponse } from "./files.ts";
import { newToken } from "./guard.ts";
import {
	type PhoneNetwork,
	phoneNetwork,
	phonePeer,
	type ReadPhoneNetwork,
} from "./phone-network.ts";
import { phoneProject } from "./phone-project.ts";
import { frameFacts } from "./project.ts";
import type { ProjectPosters } from "./project-posters.ts";
import type { ProjectRegistry } from "./projects.ts";
import { parseBody } from "./route-io.ts";
import { projectAgentRoute, type RouteContext } from "./routes.ts";
import { atomicWriteFile } from "./storage.ts";

// New desktop agent operations require an explicit decision before reaching a phone.
const phoneAgentActions = new Set([
	"GET /agent",
	"GET /agent/conversations",
	"POST /agent/conversations",
	"POST /agent/prompt",
	"POST /agent/cancel",
	"POST /agent/approval",
]);
const INVITE_MS = 5 * 60_000;
const DEVICE_SECONDS = 365 * 86400;
interface ProjectRef {
	scope?: "project";
	project: string;
	folder: string;
}
type Grant = ProjectRef | { scope: "workspace" };
function sameGrant(a: Grant, b: Grant): boolean {
	if (a.scope === "workspace" || b.scope === "workspace")
		return a.scope === b.scope;
	return a.project === b.project && a.folder === b.folder;
}
type Device = Grant & {
	ai_enabled?: boolean;
	address: string;
	network: string;
	id: string;
	name: string;
	hash: string;
	until: number;
};
const live = (d: { until: number }) => d.until > Date.now();
const onNetwork = (d: Device, network: PhoneNetwork) =>
	d.network === network.identity && d.address === network.address;
interface State {
	schema: 1;
	network: PhoneNetwork;
	port: number;
	devices: Device[];
}
const digest = (input: string) =>
	createHash("sha256").update(input).digest("hex");
const deny = () =>
	apiError(
		401,
		"phone_access_required",
		"이 휴대폰의 연결이 만료되었거나 해제되었습니다. 컴퓨터에서 QR을 다시 여세요.",
	);
const unavailable = () =>
	apiError(
		409,
		"phone_network_unavailable",
		"사설 Wi-Fi의 주소와 게이트웨이를 확인할 수 없습니다. 두 기기를 같은 Wi-Fi에 연결하세요.",
	);
const routeForbidden = (message: string) =>
	apiError(403, "phone_route_forbidden", message);
const notRestored = (why: string) =>
	console.warn("phone pairing could not restore the saved listener", why);
const sameNetwork = (a: PhoneNetwork | undefined, b: PhoneNetwork) =>
	a?.address === b.address && a.identity === b.identity;
function json(
	fields: Record<string, unknown>,
	headers?: Record<string, string>,
) {
	return Response.json(
		{ ok: true, ...fields },
		{ headers: { "cache-control": "no-store", ...headers } },
	);
}
function guarded(error: unknown) {
	return errorResponse(
		error instanceof ApiError
			? error
			: apiError(
					500,
					"phone_pairing_failed",
					"휴대폰 연결 요청을 처리하지 못했습니다.",
				),
	);
}

export class PhonePairing {
	readonly #file: string;
	#closed = false;
	#bound?: PhoneNetwork;
	readonly #cookieName: string;
	#ready?: Promise<void>;
	#state?: State;
	#server?: Bun.Server<undefined>;
	#timer?: ReturnType<typeof setInterval>;
	readonly #pending = new Map<string, Grant & { until: number }>();
	readonly #access = new Map<string, AbortController>();
	/** Why the saved address did not open the last time, so that the log says it once. */
	#listenProblem: string | undefined;

	constructor(
		private dataDir: string,
		private webDir: string,
		private projects: ProjectRegistry,
		private posters: Pick<ProjectPosters, "cached">,
		private network: ReadPhoneNetwork = phoneNetwork,
		private watchMs = 5000,
		private ai?: Pick<
			RouteContext,
			| "jobs"
			| "agent"
			| "socketPath"
			| "productionApprovals"
			| "projects"
			| "analysis"
			| "publishing"
		>,
	) {
		this.#file = join(dataDir, "phone-pairing.json");
		this.#cookieName = `fishcut_phone_${digest(dataDir).slice(0, 16)}`;
		if (!existsSync(this.#file)) return;
		try {
			const state: State = JSON.parse(readFileSync(this.#file, "utf8"));
			if (
				state.schema !== 1 ||
				!state.network ||
				!Number.isInteger(state.port) ||
				state.port < 1 ||
				state.port > 65535 ||
				!Array.isArray(state.devices) ||
				!state.devices.every(
					(d) =>
						typeof d.address === "string" &&
						typeof d.network === "string" &&
						typeof d.id === "string" &&
						(d.scope === "workspace" ||
							((d.scope === undefined || d.scope === "project") &&
								typeof d.project === "string" &&
								typeof d.folder === "string")) &&
						typeof d.name === "string" &&
						/^[a-f0-9]{64}$/.test(d.hash) &&
						Number.isFinite(d.until),
				)
			) {
				notRestored("phone-pairing.json does not hold the expected fields");
				return;
			}
			this.#state = state;
			if (!state.devices.some(live)) return;
			this.#watch();
			const current = this.network();
			if (current instanceof Promise)
				this.#ready = current
					.then((network) => this.#reconcile(network, state))
					.catch((error) => notRestored(safeDiagnostic(error)));
			else this.#reconcile(current, state);
		} catch (error) {
			notRestored(safeDiagnostic(error));
		}
	}
	#save(state: State) {
		atomicWriteFile(this.#file, JSON.stringify(state), 0o600);
		this.#state = state;
	}
	#listen(network: PhoneNetwork, port: number, recoverBusyPort = false) {
		if (this.#server) return;
		try {
			this.#server = Bun.serve({
				hostname: network.address,
				port,
				idleTimeout: 0,
				maxRequestBodySize: 256 * 1024 * 1024,
				fetch: async (req, server) => {
					try {
						const peer = server.requestIP(req)?.address;
						if (!peer || !server.port || !phonePeer(peer, network))
							throw deny();
						return await this.#receive(req, network, server.port);
					} catch (error) {
						return guarded(error);
					}
				},
			});
		} catch (error) {
			if (
				recoverBusyPort &&
				port &&
				error instanceof Error &&
				"code" in error &&
				error.code === "EADDRINUSE"
			) {
				this.#listen(network, 0);
				return;
			}
			throw apiError(
				409,
				"phone_bind_failed",
				withCause(
					"저장한 휴대폰 연결 주소나 포트를 열 수 없습니다",
					error,
					"원인 미확인",
				),
			);
		}
		this.#bound = network;
		this.#watch();
	}
	#watch() {
		if (this.#timer) return;
		this.#timer = setInterval(async () => {
			const snapshot = this.#state;
			if (snapshot) this.#reconcile(await this.network(), snapshot);
		}, this.watchMs);
		this.#timer.unref();
	}
	#reconcile(network: PhoneNetwork | undefined, snapshot: State) {
		if (this.#closed || this.#state !== snapshot) return;
		for (const [key, invite] of this.#pending)
			if (!live(invite)) this.#pending.delete(key);
		const valid = snapshot.devices.filter(live);
		for (const device of snapshot.devices)
			if (!live(device)) this.#abort(device.id, "revoked");
		this.#leaveUnless(network);
		const remembered = network && valid.some((d) => onNetwork(d, network));
		if (!this.#pending.size && !remembered) this.#stopListener();
		if (!this.#server && network && remembered) {
			// Only the saved port may restore an existing bookmark in the background.
			try {
				this.#listen(network, snapshot.port);
				this.#listenProblem = undefined;
			} catch (error) {
				// tried again on every look: the same cause is written once
				const problem = safeDiagnostic(error);
				if (problem !== this.#listenProblem)
					console.warn(
						"phone pairing could not reopen the saved address",
						problem,
					);
				this.#listenProblem = problem;
			}
		}
		if (!this.#pending.size && !valid.length) this.#stopWatch();
	}
	#stopWatch() {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}
	#abort(id: string, reason: string) {
		this.#access.get(id)?.abort(reason);
		this.#access.delete(id);
	}
	#leaveUnless(network: PhoneNetwork | undefined) {
		if (this.#bound && !sameNetwork(network, this.#bound)) this.#stopListener();
	}
	stop() {
		this.#closed = true;
		this.#stopWatch();
		this.#stopListener();
	}
	#stopListener() {
		for (const id of this.#access.keys()) this.#abort(id, "disconnected");
		this.#pending.clear();
		void this.#server?.stop(true);
		this.#server = undefined;
		this.#bound = undefined;
	}
	async manage(req: Request): Promise<Response> {
		try {
			await this.#ready;
			const pathname = new URL(req.url).pathname;
			const base = "/api/phone-pairing";
			const workspaceRevoke =
				/^\/api\/phone-pairing\/workspace\/devices\/([^/]+)$/.exec(pathname);
			const projectPath = /^\/api\/phone-pairing\/([^/]+)(?:\/([^/]+))?$/.exec(
				pathname,
			);
			let grant: Grant;
			if (pathname === base || workspaceRevoke) grant = { scope: "workspace" };
			else if (projectPath?.[1]) {
				const p = this.projects.get(decodeURIComponent(projectPath[1]));
				grant = { project: p.id, folder: p.dir };
			} else throw notFound("Unknown pairing route.");
			const deviceId = workspaceRevoke?.[1] ?? projectPath?.[2];
			if (req.method === "PUT" && workspaceRevoke && deviceId) {
				const body = await parseBody(req, 1024);
				if (
					typeof body.ai_enabled !== "boolean" ||
					Object.keys(body).length !== 1
				)
					throw badParams("AI permission must be true or false.");
				const state = this.#state;
				const device = state?.devices.find(
					(d) => d.scope === "workspace" && d.id === deviceId && live(d),
				);
				if (!state || !device) throw notFound("Unknown workspace device.");
				if ((device.ai_enabled === true) !== body.ai_enabled) {
					this.#save({
						...state,
						devices: state.devices.map((d) =>
							d === device ? { ...d, ai_enabled: body.ai_enabled === true } : d,
						),
					});
					this.#abort(device.id, "phone_permissions");
				}
				return json({});
			}
			const devices = this.#state?.devices ?? [];
			const matches = (d: Grant) => sameGrant(d, grant);
			if (req.method === "GET" && !deviceId) {
				const pending = [...this.#pending.values()].find(
					(d) => matches(d) && live(d),
				);
				return json({
					pending_expires_at: pending
						? new Date(pending.until).toISOString()
						: null,
					devices: devices
						.filter((d) => matches(d) && live(d))
						.map((d) => ({
							id: d.id,
							name: d.name,
							...defined({
								ai_enabled:
									d.scope === "workspace" ? d.ai_enabled === true : undefined,
							}),
						})),
				});
			}
			if (req.method === "DELETE" && deviceId) {
				const device = devices.find((d) => matches(d) && d.id === deviceId);
				if (!device || !this.#state)
					throw notFound("This device is not paired to the project.");
				this.#save({
					...this.#state,
					devices: devices.filter((d) => d !== device),
				});
				this.#abort(device.id, "revoked");
				return json({});
			}
			if (req.method !== "POST" || deviceId)
				throw notFound("Unknown pairing route.");
			const network = await this.network();
			if (!network || this.#closed) throw unavailable();
			const previous = this.#state;
			const same = previous && sameNetwork(network, previous.network);
			this.#leaveUnless(network);
			this.#listen(network, previous?.port ?? 0, true);
			const port = this.#server?.port;
			if (!port) throw unavailable();
			if (!same || port !== previous?.port) {
				try {
					this.#save({
						schema: 1,
						network,
						port,
						devices: previous?.devices.filter(live) ?? [],
					});
				} catch (error) {
					this.#stopListener();
					throw error;
				}
			}
			for (const [key, invite] of this.#pending)
				if (matches(invite)) this.#pending.delete(key);
			const key = newToken(),
				until = Date.now() + INVITE_MS;
			this.#pending.set(digest(key), { ...grant, until });
			const entry =
				grant.scope === "workspace"
					? `/mobile/#/pair/${key}`
					: `/phone/#/pair/${encodeURIComponent(grant.project)}/${key}`;
			return json({
				url: `http://${network.address}:${port}${entry}`,
				expires_at: new Date(until).toISOString(),
			});
		} catch (error) {
			return guarded(error);
		}
	}
	async #receive(req: Request, network: PhoneNetwork, port: number) {
		const host = `${network.address}:${port}`,
			origin = `http://${host}`;
		const given = req.headers.get("origin");
		if (
			req.headers.get("host") !== host ||
			(given !== null && given !== origin) ||
			(req.method !== "GET" && given !== origin) ||
			(["cross-site", "same-site"].includes(
				req.headers.get("sec-fetch-site") ?? "",
			) &&
				!(
					req.method === "GET" &&
					req.headers.get("sec-fetch-mode") === "navigate"
				))
		)
			throw apiError(
				403,
				"forbidden_origin",
				"This phone request must come from the pairing address.",
			);
		const path = new URL(req.url).pathname;
		const shell = path === "/phone/" || path === "/mobile/";
		if (
			req.headers.get("service-worker") === "script" &&
			path !== "/mobile/fishcut-worker.js"
		)
			throw notFound("No workspace worker at this address.");
		// PWA files on this listener belong exclusively to the workspace app.
		// In particular, no root-scoped worker is served on the phone origin.
		if (
			/\/(?:fishcut-worker\.js|workspace\.webmanifest|fishcut-(?:180|192|512)\.png)$/.test(
				path,
			)
		) {
			if (req.method === "GET" && /^\/mobile\/[^/]+$/.test(path))
				return webResponse(req, this.webDir);
			throw notFound("No workspace asset at this address.");
		}

		if (
			req.method === "GET" &&
			(shell ||
				/^\/(?:(?:phone|mobile)\/)?[\w.-]+\.(?:js|css|woff2?|ttf|png|svg|ico)$/i.test(
					path,
				))
		) {
			const target = shell ? "/" : path.replace(/^\/(?:phone|mobile)\//, "/");
			return webResponse(new Request(origin + target), this.webDir);
		}
		const match = /^\/api\/projects\/([^/]+)(\/.*)?$/.exec(path);
		const list = path === "/api/projects" && req.method === "GET";
		const models =
			path === "/api/agent/models" &&
			req.method === "GET" &&
			!new URL(req.url).search;
		const workspaceRedeem =
			path === "/api/phone-pairing/redeem" && req.method === "POST";
		if (!match && !list && !models && !workspaceRedeem)
			throw routeForbidden("This action is unavailable on the phone.");
		const id = match?.[1] ? decodeURIComponent(match[1]) : undefined;
		const workspaceCookie = `${this.#cookieName}_workspace`;
		const cookieHash = (name: string) => {
			const cookie = (req.headers.get("cookie") ?? "")
				.split(";")
				.map((s) => s.trim())
				.find((s) => s.startsWith(`${name}=`))
				?.slice(name.length + 1);
			return cookie ? digest(cookie) : undefined;
		};
		if (
			workspaceRedeem ||
			(req.method === "POST" && match?.[2] === "/phone-pairing/redeem")
		) {
			const { key, name } = await parseBody(req, 2048);
			const hash = typeof key === "string" ? digest(key) : "";
			if (
				!this.#pending.has(hash) ||
				!sameNetwork(await this.network(), network)
			)
				throw deny();
			const invite = this.#pending.get(hash),
				state = this.#state;
			if (
				!invite ||
				(invite.scope === "workspace"
					? !workspaceRedeem
					: workspaceRedeem || invite.project !== id) ||
				!live(invite) ||
				!state ||
				!sameNetwork(this.#bound, network) ||
				(invite.scope !== "workspace" &&
					this.projects.get(invite.project).dir !== invite.folder)
			)
				throw deny();
			const cookieName = workspaceRedeem ? workspaceCookie : this.#cookieName;
			const priorHash = cookieHash(cookieName);
			const existing = state.devices.find(
				(d) =>
					d.hash === priorHash &&
					onNetwork(d, network) &&
					sameGrant(d, invite) &&
					live(d),
			);
			const secret = newToken();
			const device = {
				address: network.address,
				network: network.identity,
				...(invite.scope === "workspace"
					? {
							scope: "workspace" as const,
							// a new phone starts with the AI 작업실 on (#2249); one the person turned off stays off
							ai_enabled: existing?.ai_enabled ?? true,
						}
					: { project: invite.project, folder: invite.folder }),
				id: existing?.id ?? randomUUID(),
				name:
					typeof name === "string" && name.trim()
						? name.trim().slice(0, 80)
						: "휴대폰",
				hash: digest(secret),
				until: Date.now() + DEVICE_SECONDS * 1000,
			};
			this.#save({
				...state,
				devices: [
					...state.devices.filter((d) => live(d) && d !== existing),
					device,
				],
			});
			this.#pending.delete(hash);
			if (existing) this.#abort(existing.id, "renewed");
			const cookiePath =
				invite.scope === "workspace"
					? "/api"
					: `/api/projects/${encodeURIComponent(invite.project)}`;
			return json(
				invite.scope === "workspace" ? {} : { project_id: invite.project },
				{
					"set-cookie": `${cookieName}=${secret}; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=${DEVICE_SECONDS}`,
				},
			);
		}
		const workspaceHash = cookieHash(workspaceCookie);
		const projectHash = cookieHash(this.#cookieName);
		if (list && !workspaceHash && projectHash)
			throw routeForbidden(
				"This project connection cannot list the workspace.",
			);
		const devices =
			this.#state?.devices.filter((d) => onNetwork(d, network) && live(d)) ??
			[];
		const workspace =
			workspaceHash &&
			devices.find((d) => d.scope === "workspace" && d.hash === workspaceHash);
		const aiEnabled = !!workspace && workspace.ai_enabled === true;
		const forbidAI = () =>
			apiError(
				403,
				"phone_ai_forbidden",
				"Mac 설정에서 이 휴대폰의 AI 작업실을 허용하세요.",
			);
		if (models) {
			if (!aiEnabled || !this.ai) throw forbidAI();
			const catalog = await this.ai.agent().catalog();
			if (!this.#state?.devices.includes(workspace)) throw forbidAI();
			return json({ ...catalog });
		}
		if (list) {
			if (!workspace) throw deny();
			// the 분석 프로젝트 marker, so the phone hides these projects too (#2541); the sources stay in the document
			const analysisOf = this.ai?.analysis.snapshot();
			return json({
				ai_enabled: aiEnabled,
				projects: this.projects.list().map((p) => {
					const cached = this.posters.cached(p);
					const analysis = analysisOf?.(p.doc);
					return {
						id: p.id,
						name: p.doc.name,
						opened_at: p.openedAt.toISOString(),
						revision: p.revision,
						base_revision: p.baseRevision,
						...frameFacts(p.doc),
						...(analysis ? { analysis: { ...analysis } } : {}),
						...truthy({
							app_opened_at: p.appOpenedAt?.toISOString(),
							poster_url:
								cached &&
								`/api/projects/${encodeURIComponent(p.id)}/poster/${cached.hash}`,
						}),
					};
				}),
			});
		}
		if (!id) throw deny();
		const scoped =
			projectHash &&
			devices.find(
				(d) =>
					d.scope !== "workspace" && d.project === id && d.hash === projectHash,
			);
		const device = workspace || scoped;
		if (!device) throw deny();
		const project = this.projects.get(id);
		if (device.scope !== "workspace" && device.folder !== project.dir)
			throw deny();
		const action = match?.[2] ?? "";
		if (workspace && req.method === "GET" && action.startsWith("/poster/")) {
			const cached = this.posters.cached(project);
			if (
				!cached ||
				new URL(req.url).search ||
				action !== `/poster/${cached.hash}`
			)
				throw notFound("This project poster is unavailable.");
			return fileResponse(req, cached.file);
		}
		let controller = this.#access.get(device.id);
		if (!controller) {
			controller = new AbortController();
			this.#access.set(device.id, controller);
		}
		const access = controller.signal;
		const stillAllowed = () => {
			if (access.aborted || !live(device) || this.projects.get(id) !== project)
				throw deny();
		};
		if (action === "/import" && req.method === "POST") {
			if (!aiEnabled || !this.ai) throw forbidAI();
			return importRoute(req, this.ai, project, stillAllowed);
		}
		if (action === "/agent" || action.startsWith("/agent/")) {
			if (
				!aiEnabled ||
				!this.ai ||
				!phoneAgentActions.has(`${req.method} ${action}`)
			)
				throw forbidAI();
			const query = new URL(req.url).searchParams;
			if (
				[...query.keys()].some((k) => k !== "conversation") ||
				query.getAll("conversation").length > 1
			)
				throw badParams("Unknown conversation parameters.");
			const answer = await projectAgentRoute(
				req,
				this.ai,
				project,
				action.slice(1),
				stillAllowed,
				access,
			);
			stillAllowed();
			return answer;
		}
		return phoneProject(
			req,
			project,
			action,
			this.dataDir,
			access,
			stillAllowed,
			aiEnabled,
		);
	}
}
