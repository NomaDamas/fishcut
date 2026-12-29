// The remote address (Tailscale 원격 모드) takes only the remote list (remote-access.ts, #2093): every other route is
// 403 `remote_route_forbidden` with or without a credential, the rows that read a body or query refuse paths there,
// and project media is served only from files whose real path stays in the project, on every port. A request that
// carries the identity header Tailscale Serve adds for a tailnet user also takes the AI 작업실 rows (#2135) when the
// device behind it is the Mac's own login and the person turned it on (#2155), and still nothing else.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { PiAgentProvider } from "@fishcut/core/agent";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import {
	type Continuation,
	PiAgentHost,
	type PiSessionOptions,
} from "../src/pi-agent.ts";
import { PiProductionApprovals } from "../src/pi-production-approval.ts";
import { PiSignIn } from "../src/pi-sign-in.ts";
import {
	REMOTE_ROUTES,
	remoteRoute,
	TAILNET_ROUTES,
	tailnetRequest,
} from "../src/remote-access.ts";
import { route as dispatch, type RouteContext } from "../src/routes.ts";
import * as storage from "../src/storage.ts";
import { loginOfHeader, TailnetDevices } from "../src/tailnet-devices.ts";
import type { TailnetDevice, TailnetLookup } from "../src/tailnet-lookup.ts";
import { turnedOffMidway } from "./turned-off-midway.ts";

const CLIP = resolve(
	import.meta.dir,
	"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
);
const ORIGIN = "https://fishcut.example.ts.net";
const HOST = new URL(ORIGIN).host;
// Synthetic values only: no real login, device or address of a tailnet appears in this repository.
const OWNER = "owner@example.com";
const PHONE: TailnetDevice = {
	id: "nPhoneTest1CNTRL",
	name: "test-phone",
	login: OWNER,
};
const LAPTOP: TailnetDevice = {
	id: "nLaptopTest2CNTRL",
	name: "test-laptop",
	login: OWNER,
};
const STRANGER: TailnetDevice = {
	id: "nGuestTest3CNTRL",
	name: "guest-laptop",
	login: "guest@example.com",
};
const ADDRESS = {
	phone: "100.64.0.11",
	laptop: "100.64.0.12",
	stranger: "100.64.0.13",
};

/** What `tailscale whois` and `status` would answer for a tailnet of three devices; every question is counted. */
class FakeTailnet implements TailnetLookup {
	owners: string | undefined = OWNER;
	broken = false;
	readonly asked: string[] = [];
	readonly devices = new Map<string, TailnetDevice>([
		[ADDRESS.phone, PHONE],
		[ADDRESS.laptop, LAPTOP],
		[ADDRESS.stranger, STRANGER],
	]);
	async owner() {
		this.asked.push("owner");
		if (this.broken) throw new Error("the CLI did not answer");
		return this.owners;
	}
	async whois(address: string) {
		this.asked.push(`whois ${address}`);
		if (this.broken) throw new Error("the CLI did not answer");
		return this.devices.get(address);
	}
}
const tailnetLookup = new FakeTailnet();

const root = mkdtempSync(join("/tmp", "fc-remote."));
const projectDir = join(root, "projects", "remote");
const otherDir = join(root, "elsewhere");
let daemon: Daemon;
let token = "";
let doc: VideoDocument;

/**
 * Every route the daemon answers on its port, as `METHOD /path` with `:name` for one segment: the dispatcher's own
 * (routes.ts, checked against its source below), the routers it hands to (publishing, keys, providers, discovery,
 * searches, presets, voices) and the phone management the daemon answers itself. A route missing here is still refused
 * remotely (the list is default-deny); this table is what the test can name.
 */
const ROUTES = [
	"GET /<web app>",
	"GET /launch",
	"GET /health",
	"GET /api/external-agents",
	"GET /api/skills",
	"GET /api/skills/manage",
	"GET /api/skills/detail",
	"GET /api/skills/directory",
	"POST /api/skills/enable",
	"POST /api/skills/disable",
	"POST /api/skills/remove",
	"POST /api/skills/restore",
	"POST /api/skills/install",
	"GET /api/agent/workspace",
	"GET /api/agent/workspace/conversations",
	"POST /api/agent/workspace/conversations",
	"POST /api/agent/workspace/attachments",
	"POST /api/agent/workspace/prompt",
	"POST /api/agent/workspace/steer",
	"POST /api/agent/workspace/cancel",
	"POST /api/agent/workspace/approval",
	"PUT /api/agent/workspace/permission-mode",
	"GET /api/agent/conversations",
	"GET /api/agent/activity",
	"GET /api/agent/models",
	"GET /api/agent/claude-code",
	"GET /api/agent/providers",
	"POST /api/agent/providers",
	"DELETE /api/agent/providers/:id",
	"GET /api/agent/sign-in",
	"POST /api/agent/sign-in",
	"DELETE /api/agent/sign-in",
	"PUT /api/agent/models/default",
	"PUT /api/agent/thinking/default",
	"GET /api/agent/permission-mode",
	"PUT /api/agent/permission-mode",
	"GET /api/commands",
	"GET /api/job-types",
	"GET /api/export/options",
	"POST /api/export/folder-grants",
	"GET /api/templates",
	"GET /api/stage3d/kit",
	"GET /api/models",
	"GET /api/text-combos",
	"GET /api/image-styles",
	"GET /api/image-styles/:id/preview",
	"POST /api/image-styles/prompt",
	"GET /api/library/audio",
	"GET /api/library/audio/:id",
	"GET /api/library/audio/:id/file",
	"GET /api/library/starter",
	"POST /api/library/starter",
	"GET /api/capcut-luts/file",
	"POST /api/render/cache",
	"POST /api/shutdown",
	"GET /api/presence",
	"GET /api/launch-url",
	"POST /api/projects/new-folder",
	"GET /api/projects",
	"POST /api/projects",
	"POST /api/projects/open",
	"POST /api/projects/edition",
	"POST /api/capcut/draft-project",
	"POST /api/capcut/draft-cover",
	"POST /api/bundles/import",
	"POST /api/jobs/:id/cancel",
	"GET /api/jobs/:id",
	// one project
	"POST /api/projects/:id/giphy/search",
	"POST /api/projects/:id/giphy/import",
	"GET /api/projects/:id/agent",
	"GET /api/projects/:id/agent/conversations",
	"POST /api/projects/:id/agent/conversations",
	"POST /api/projects/:id/agent/prompt",
	"POST /api/projects/:id/agent/steer",
	"POST /api/projects/:id/agent/approval",
	"POST /api/projects/:id/agent/template",
	"POST /api/projects/:id/agent/cancel",
	"PUT /api/projects/:id/agent/permission-mode",
	"POST /api/projects/:id/gesture/begin",
	"POST /api/projects/:id/gesture/update",
	"POST /api/projects/:id/gesture/commit",
	"POST /api/projects/:id/gesture/cancel",
	"POST /api/projects/:id/import",
	"GET /api/projects/:id",
	"GET /api/projects/:id/events",
	"POST /api/projects/:id/bundle",
	"POST /api/projects/:id/language-version",
	"POST /api/projects/:id/edition",
	"GET /api/projects/:id/language-check",
	"GET /api/projects/:id/default-sounds",
	"GET /api/projects/:id/style-check",
	"GET /api/projects/:id/text-layout",
	"POST /api/projects/:id/fonts/import",
	"POST /api/projects/:id/luts/import",
	"GET /api/projects/:id/luts/file",
	"GET /api/projects/:id/fonts/:family/:weight",
	"GET /api/projects/:id/poster",
	"GET /api/projects/:id/media/:asset",
	"GET /api/projects/:id/speech-samples/:name",
	"GET /api/projects/:id/media/:asset/stems/:stem",
	"GET /api/projects/:id/references/:ref/analysis-record",
	"GET /api/projects/:id/references/:ref/cuts/:cut",
	"GET /api/projects/:id/references/:ref/bgm",
	"GET /api/projects/:id/media/:asset/path",
	"GET /api/projects/:id/media/:asset/peaks",
	"POST /api/projects/:id/done",
	"GET /api/projects/:id/capcut-trash",
	"POST /api/projects/:id/capcut-trash",
	"GET /api/projects/:id/versions",
	"GET /api/projects/:id/versions/:version/picture",
	"POST /api/projects/:id/versions/:version/open",
	"POST /api/projects/:id/close",
	"POST /api/projects/:id/apply",
	"POST /api/projects/:id/draft/judge",
	"POST /api/projects/:id/draft/reimport",
	"POST /api/projects/:id/undo",
	"POST /api/projects/:id/redo",
	"GET /api/projects/:id/publishing/preview",
	"GET /api/projects/:id/publishing/copy",
	"POST /api/projects/:id/publishing/copy",
	"GET /api/projects/:id/publishing/channel",
	"POST /api/projects/:id/publishing/channel",
	"GET /api/projects/:id/speech/voice",
	"POST /api/projects/:id/publishing/schedules",
	"GET /api/projects/:id/jobs",
	"POST /api/projects/:id/jobs",
	// publishing (publishing.ts, publish-schedule.ts, channel-sync.ts)
	"GET /api/publishing",
	"GET /api/publishing/manage",
	"POST /api/publishing/manage/review",
	"POST /api/publishing/manage/apply",
	"GET /api/publishing/metrics",
	"GET /api/publishing/metrics/channels/:id",
	"GET /api/publishing/pictures/:file",
	"GET /api/publishing/words",
	"POST /api/publishing/apps/:platform",
	"DELETE /api/publishing/apps/:platform",
	"POST /api/publishing/apps/youtube/import",
	"POST /api/publishing/connect",
	"GET /api/publishing/connections/:id",
	"POST /api/publishing/connections/:id/complete",
	"POST /api/publishing/channels/:id/disconnect",
	"POST /api/publishing/channels/:id/profile",
	"POST /api/publishing/channels/:id/restore",
	"GET /api/publishing/channels/:id/defaults",
	"POST /api/publishing/channels/:id/defaults",
	"POST /api/publishing/channels/:id/exposure-check",
	"POST /api/publishing/drive/disconnect",
	"GET /api/publishing/tiktok-business",
	"POST /api/publishing/tiktok-business/connect",
	"GET /api/publishing/tiktok-business/connections/:id",
	"POST /api/publishing/tiktok-business/connections/:id/choose",
	"POST /api/publishing/tiktok-business/disconnect",
	"POST /api/publishing/videos",
	"GET /api/publishing/pinned-templates",
	"POST /api/publishing/pinned-templates",
	"DELETE /api/publishing/pinned-templates/:name",
	"GET /api/publishing/schedules",
	"POST /api/publishing/schedules/:id/cancel",
	"GET /api/publishing/sync",
	"POST /api/publishing/sync",
	"GET /api/publishing/sync/insights/:channel",
	// keys, providers, model downloads, voices
	"GET /api/keys",
	"POST /api/keys/check",
	"PUT /api/keys/:name",
	"DELETE /api/keys/:name",
	"POST /api/keys/:name/check",
	"GET /api/providers",
	"GET /api/providers/:id",
	"POST /api/providers/:id/refresh",
	"PUT /api/providers/:id/config",
	"POST /api/providers/:id/models/select",
	"POST /api/providers/:id/models/:model/download",
	"GET /api/providers/:id/voices/:voice/preview",
	"GET /api/model-downloads/:id",
	"POST /api/model-downloads/:id/cancel",
	"POST /api/voices",
	// presets
	"GET /api/text-styles",
	"POST /api/text-styles",
	"DELETE /api/text-styles/:id",
	"GET /api/voice-presets",
	"GET /api/voice-presets/:id/sample",
	"POST /api/voice-presets",
	"DELETE /api/voice-presets/:id",
	"GET /api/readings",
	"POST /api/readings",
	// searches
	"GET /api/audio-search",
	"GET /api/audio-search/sources",
	"GET /api/audio-search/preview/:source/:id",
	"GET /api/audio-search/brand/:source/:variant",
	"GET /api/visual-search",
	"GET /api/visual-search/sources",
	"GET /api/visual-search/preview/:source/:id",
	"GET /api/visual-search/preview-video/:source/:id",
	"GET /api/visual-search/brand/:source/:variant",
	// reference discovery (discover-routes.ts)
	"GET /api/discover/providers",
	"GET /api/discover/searches",
	"GET /api/discover/results",
	"GET /api/discover/saved",
	// the 레퍼런스 보관함 (#2827): not on the remote list
	"GET /api/discover/shelf",
	// 둘러보기 and 적어 둔 말 (#2837): not on the remote list
	"GET /api/discover/browse",
	"GET /api/discover/browse/row",
	"GET /api/discover/words",
	"POST /api/discover/words",
	"POST /api/discover/words/remove",
	"POST /api/discover/search",
	"POST /api/discover/import",
	"POST /api/discover/link",
	"GET /api/discover/accounts",
	"POST /api/discover/accounts",
	"POST /api/discover/accounts/refresh",
	"GET /api/discover/accounts/:id",
	"GET /api/discover/accounts/:id/candidates",
	"POST /api/discover/accounts/:id/refresh",
	"POST /api/discover/accounts/:id/unfollow",
	"GET /api/discover/searches/:id",
	"POST /api/discover/searches/:id/cancel",
	"GET /api/discover/candidates/:id",
	"GET /api/discover/candidates/:id/thumbnail",
	"POST /api/discover/candidates/:id/save",
	"POST /api/discover/candidates/:id/unsave",
	"POST /api/discover/candidates/:id/tag",
	"POST /api/discover/candidates/:id/untag",
	"POST /api/discover/candidates/:id/attach",
	// reference datasets (#2215): none is on the remote list, the reads included
	"GET /api/discover/datasets",
	"POST /api/discover/datasets",
	"GET /api/discover/datasets/:id/rows",
	"GET /api/discover/datasets/:id/rows/:row",
	"POST /api/discover/datasets/:id/rows/:row/candidate",
	"POST /api/discover/datasets/:id/remove",
	"GET /api/discover/datasets/:id/rows/:row/picture",
	"POST /api/discover/datasets/:id/pictures",
	// card pictures the daemon fetches (#2229): the request is not on the remote list either
	"POST /api/discover/thumbnails",
	// phone management (answered by the daemon before routes.ts)
	"GET /api/phone-pairing",
	"POST /api/phone-pairing",
	"POST /api/phone-pairing/:id",
	"GET /api/phone-pairing/workspace/devices",
	// tailnet devices (answered by the daemon before routes.ts): the status is on the remote list, the management is not
	"GET /api/tailnet/device",
	"GET /api/tailnet-devices",
	"PUT /api/tailnet-devices/:id",
] as const;

function fixture(): VideoDocument {
	const kinds = createDefaultKinds();
	const bytes = readFileSync(CLIP);
	const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
	const image = (id: string, path: string) =>
		createAsset(kinds, {
			id,
			kind: "image",
			source: { root: "project", path, sha256 },
			props: { width: 1, height: 1 },
		});
	return {
		...createDocument({
			name: "remote",
			canvas: { width: 540, height: 960, fps: { num: 30, den: 1 } },
		}),
		assets: [
			createAsset(kinds, {
				id: "clip",
				kind: "video",
				source: { root: "project", path: "media/clip.mp4", sha256 },
				props: {
					duration_us: 2_000_000,
					width: 540,
					height: 960,
					has_audio: false,
				},
			}),
			// a link inside the project to a file outside it
			image("escape", "media/escape.png"),
			// a link to a folder outside it
			image("escape_dir", "media/outside/secret.png"),
			// a hidden file of the folder, named by a dot segment
			image("hidden", ".hidden/secret.png"),
		],
		tracks: [
			createTrack({
				id: "v",
				type: "visual",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "s-clip",
						kind: "video",
						asset_id: "clip",
						at_us: 0,
						duration_us: 1_000_000,
						source: { in_us: 0, out_us: 1_000_000 },
						props: {},
					}),
				],
			}),
		],
	};
}

/** A request with the remote address's Host, the way Tailscale Serve hands it to the port; no credential. */
function remote(path: string, init: RequestInit = {}) {
	return fetch(`${daemon.url}${path}`, {
		...init,
		headers: {
			host: HOST,
			...(init.method && init.method !== "GET" ? { origin: ORIGIN } : {}),
			...init.headers,
		},
	});
}

/** A request from this Mac's window (the token, the loopback Host). */
function local(path: string, init: RequestInit = {}) {
	return fetch(`${daemon.url}${path}`, {
		...init,
		headers: { authorization: `Bearer ${token}`, ...init.headers },
	});
}

const json = (body: unknown): RequestInit => ({
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

async function code(res: Response): Promise<string | undefined> {
	const body = (await res.json().catch(() => ({}))) as {
		error?: { code?: string };
	};
	return body.error?.code;
}

function concrete(pattern: string): { method: string; path: string } {
	const [method = "", path = ""] = pattern.split(" ");
	return {
		method,
		path:
			path === "/<web app>"
				? "/assets/app.js"
				: path.replace(/:id(?=\/|$)/g, doc.id).replace(/:[a-z]+/g, "x"),
	};
}

const savedKeyStore = process.env.FISHCUT_KEY_STORE;

beforeAll(async () => {
	// the publishing jobs this test starts from the Mac's side never reach the real keychain
	process.env.FISHCUT_KEY_STORE = "memory";
	mkdirSync(join(projectDir, "media"), { recursive: true });
	mkdirSync(join(projectDir, ".hidden"), { recursive: true });
	mkdirSync(otherDir, { recursive: true });
	copyFileSync(CLIP, join(projectDir, "media/clip.mp4"));
	writeFileSync(join(otherDir, "secret.png"), "outside the project");
	writeFileSync(join(projectDir, ".hidden/secret.png"), "hidden");
	symlinkSync(
		join(otherDir, "secret.png"),
		join(projectDir, "media/escape.png"),
	);
	symlinkSync(otherDir, join(projectDir, "media/outside"));
	doc = fixture();
	writeFileSync(join(projectDir, "document.json"), serializeDocument(doc));
	const web = join(root, "web");
	mkdirSync(web, { recursive: true });
	writeFileSync(
		join(web, "index.html"),
		"<!doctype html><title>fishcut</title>",
	);
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: web,
		publicUrl: ORIGIN,
		gitSha: "test",
		channelSync: { auto: false },
		tailnet: tailnetLookup,
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
	const opened = await local("/api/projects/open", json({ path: projectDir }));
	expect(opened.status).toBe(200);
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
	if (savedKeyStore === undefined) delete process.env.FISHCUT_KEY_STORE;
	else process.env.FISHCUT_KEY_STORE = savedKeyStore;
});

/** What an allowed device has of 레퍼런스 찾기 beyond the reads: its writes (#2717) and the picture of a card (#2936). */
const DISCOVER_DEVICE = [
	"GET /api/discover/candidates/:id/thumbnail",
	"POST /api/discover/accounts",
	"POST /api/discover/accounts/:id/refresh",
	"POST /api/discover/accounts/:id/unfollow",
	"POST /api/discover/candidates/:id/attach",
	"POST /api/discover/candidates/:id/save",
	"POST /api/discover/candidates/:id/unsave",
	"POST /api/discover/import",
	"POST /api/discover/search",
	"POST /api/discover/searches/:id/cancel",
	"POST /api/discover/thumbnails",
];

describe("the remote list", () => {
	test("every route outside the list is refused on the remote address", async () => {
		const outside: string[] = [];
		for (const pattern of ROUTES) {
			const { method, path } = concrete(pattern);
			if (remoteRoute(method, path)) continue;
			outside.push(pattern);
			const res = await remote(path, {
				method,
				...(method === "GET" ? {} : { body: "{}" }),
			});
			expect({ pattern, status: res.status, code: await code(res) }).toEqual({
				pattern,
				status: 403,
				code: "remote_route_forbidden",
			});
		}
		expect(outside.length).toBeGreaterThan(100);
	});

	test("every row of the list is a route the daemon has", () => {
		for (const row of [...REMOTE_ROUTES, ...TAILNET_ROUTES])
			expect(ROUTES as readonly string[]).toContain(
				`${row.method} ${row.path}`,
			);
		for (const pattern of ROUTES) {
			const { method, path } = concrete(pattern);
			for (const tailnet of [false, true]) {
				const row = remoteRoute(method, path, tailnet);
				if (row) expect(`${row.method} ${row.path}`).toBe(pattern);
			}
		}
	});

	test("the tailnet rows are exactly these, and none takes a client path or a key", () => {
		expect(TAILNET_ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
			[
				"GET /api/agent/activity",
				"GET /api/agent/conversations",
				"GET /api/agent/models",
				"GET /api/agent/workspace",
				"GET /api/publishing/metrics",
				"GET /api/publishing/pictures/:file",
				"GET /api/publishing/sync",
				// every channel at once: one by its name is refused, below (#2719)
				"POST /api/publishing/sync",
				"POST /api/agent/workspace/attachments",
				"POST /api/agent/workspace/cancel",
				"POST /api/agent/workspace/conversations",
				"POST /api/agent/workspace/prompt",
				"GET /api/projects/:id/agent",
				"GET /api/projects/:id/agent/conversations",
				"POST /api/projects/:id/agent/approval",
				"POST /api/projects/:id/agent/cancel",
				"POST /api/projects/:id/agent/conversations",
				"POST /api/projects/:id/agent/prompt",
				"POST /api/projects/:id/close",
				"POST /api/projects/:id/done",
				"POST /api/projects/:id/import",
				"PUT /api/agent/models/default",
				"PUT /api/agent/thinking/default",
				// 레퍼런스 찾기 and 가져가 분석 (#2717): device-references.test.ts has what each one takes
				...DISCOVER_DEVICE,
				"POST /api/projects",
				"POST /api/projects/:id/jobs",
			].sort(),
		);
		// a row the plain list has is not repeated
		for (const row of TAILNET_ROUTES)
			expect(REMOTE_ROUTES.map((r) => `${r.method} ${r.path}`)).not.toContain(
				`${row.method} ${row.path}`,
			);
	});

	test("the route table names every route the dispatcher matches (routes.ts)", () => {
		const source = readFileSync(
			resolve(import.meta.dir, "../src/routes.ts"),
			"utf8",
		);
		const named = new Set(ROUTES.map((r) => r.replace(/:[a-z]+/g, "*")));
		const found: string[] = [];
		for (const m of source.matchAll(
			/\b(is|at)\(\s*"([A-Z]+)"((?:,\s*"[^"]*")*),?\s*\)/g,
		)) {
			const segments = [...(m[3] ?? "").matchAll(/"([^"]*)"/g)].map(
				(s) => s[1],
			);
			const path =
				m[1] === "is"
					? `/${segments.join("/")}`
					: `/api/projects/*${segments.length ? `/${segments.join("/")}` : ""}`;
			found.push(`${m[2]} ${path}`);
		}
		expect(found.length).toBeGreaterThan(40);
		// every call with a method literal was read (none skipped by its formatting)
		expect(found.length).toBe(source.match(/\b(is|at)\(\s*"/g)?.length ?? 0);
		for (const route of found) expect([...named]).toContain(route);
	});

	test("a credential on the remote address does not widen the list", async () => {
		const res = await remote(`/api/projects/${doc.id}/jobs`, {
			...json({ type: "publish.review", params: {} }),
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${token}`,
			},
		});
		expect(res.status).toBe(403);
		expect(await code(res)).toBe("remote_route_forbidden");
	});

	test("a WebSocket to a route outside the list is refused before the upgrade", async () => {
		const res = await remote(`/api/projects/${doc.id}/jobs`, {
			headers: {
				origin: ORIGIN,
				upgrade: "websocket",
				connection: "Upgrade",
				"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
				"sec-websocket-version": "13",
			},
		});
		expect(res.status).toBe(403);
	});
});

describe("the reference screen on the remote address (#2150)", () => {
	// the reads the screen makes, and nothing else of reference discovery
	const READS = [
		"GET /api/discover/accounts",
		"GET /api/discover/accounts/:id/candidates",
		"GET /api/discover/providers",
		"GET /api/discover/results",
		"GET /api/discover/saved",
		"GET /api/discover/searches",
		"GET /api/discover/searches/:id",
	];
	const discover = ROUTES.filter((r) => r.includes(" /api/discover/"));

	test("the list has exactly those seven reads", () => {
		expect(
			REMOTE_ROUTES.filter((r) => r.path.startsWith("/api/discover/"))
				.map((r) => `${r.method} ${r.path}`)
				.sort(),
		).toEqual(READS);
		// the writes and the pictures are a device's (#2717, #2936): none of them is on this list
		expect(
			TAILNET_ROUTES.filter((r) => r.path.startsWith("/api/discover/"))
				.map((r) => `${r.method} ${r.path}`)
				.sort(),
		).toEqual(DISCOVER_DEVICE);
	});

	test("without a device's proof the reads are answered; every other discovery route, writes and the two reads left out, is refused", async () => {
		expect(discover.length).toBeGreaterThan(20);
		for (const pattern of discover) {
			const { method, path } = concrete(pattern);
			const res = await remote(path, {
				method,
				...(method === "GET" ? {} : { body: "{}" }),
			});
			if (READS.includes(pattern)) {
				// 200, or the daemon's own 404 for the made-up id: not the list's 403
				expect([pattern, [200, 404].includes(res.status)]).toEqual([
					pattern,
					true,
				]);
				expect(await code(res)).not.toBe("remote_route_forbidden");
			} else {
				expect({ pattern, status: res.status, code: await code(res) }).toEqual({
					pattern,
					status: 403,
					code: "remote_route_forbidden",
				});
			}
		}
	});

	test("a window on the Mac still has the writes", async () => {
		const res = await local(
			"/api/discover/import",
			json({ url: "https://www.youtube.com/shorts/abcdefghijk" }),
		);
		expect(res.status).toBe(200);
	});
});

describe("내 읽기 사전 on the remote address (#2168)", () => {
	test("the editor reads it, the write stays on the Mac", async () => {
		const rows = REMOTE_ROUTES.map((r) => `${r.method} ${r.path}`);
		expect(rows).toContain("GET /api/readings");
		expect(rows).not.toContain("POST /api/readings");
		const read = await remote("/api/readings");
		expect(read.status).toBe(200);
		expect(
			Array.isArray(((await read.json()) as { entries: unknown }).entries),
		).toBe(true);
		const write = await remote(
			"/api/readings",
			json({ written: "GPU", language: "ko", spoken: "지피유" }),
		);
		expect({ status: write.status, code: await code(write) }).toEqual({
			status: 403,
			code: "remote_route_forbidden",
		});
		// the Mac's window still writes it
		const mac = await local(
			"/api/readings",
			json({ written: "GPU", language: "ko", spoken: "지피유" }),
		);
		expect(mac.status).toBe(200);
		const after = await remote("/api/readings");
		expect(
			((await after.json()) as { entries: { written: string }[] }).entries.map(
				(e) => e.written,
			),
		).toContain("GPU");
	});
});

describe("publishing and paths from the remote address", () => {
	test("no publishing job, no publishing API", async () => {
		for (const type of ["publish.review", "publish.upload"]) {
			const res = await remote(
				`/api/projects/${doc.id}/jobs`,
				json({ type, params: {} }),
			);
			expect(res.status).toBe(403);
			expect(await code(res)).toBe("remote_route_forbidden");
			// the same start from this Mac's window reaches the job (its params are what it refuses)
			const mac = await local(
				`/api/projects/${doc.id}/jobs`,
				json({ type, params: {} }),
			);
			expect(await code(mac)).not.toBe("remote_route_forbidden");
		}
		for (const [method, path] of [
			["GET", "/api/publishing"],
			["POST", "/api/publishing/connect"],
			["GET", "/api/publishing/tiktok-business"],
			["POST", "/api/publishing/tiktok-business/connect"],
			["GET", "/api/publishing/tiktok-business/connections/example"],
			["POST", "/api/publishing/tiktok-business/connections/example/choose"],
			["POST", "/api/publishing/tiktok-business/disconnect"],
			["GET", "/api/publishing/manage?channel=demo&action=creator_info"],
			["POST", "/api/publishing/manage/review"],
			["POST", "/api/publishing/manage/apply"],
			[
				"GET",
				`/api/projects/${doc.id}/publishing/preview?sha256=${"0".repeat(64)}`,
			],
			["POST", `/api/projects/${doc.id}/publishing/schedules`],
		] as const) {
			const res = await remote(path, {
				method,
				...(method === "POST" ? { body: "{}" } : {}),
			});
			expect(res.status).toBe(403);
		}
	});

	test("open takes only a listed project, never a new or other folder", async () => {
		// the card sends the path the list gave it (the folder's physical path)
		const listed = daemon.projects.list().map((p) => p.dir);
		const [dir = ""] = listed;
		for (const body of [
			{ path: otherDir },
			{ path: join(root, "new"), create: true },
			{ create: true },
			{ path: dir, create: true },
			{ path: dir, name: "다른 이름" },
			{ path: `${dir}/` },
			// by post the folder is the publish record's, listed or not: this computer only (#2793)
			{ post: "instagram:anything" },
			{ post: "instagram:anything", path: dir },
		]) {
			const res = await remote("/api/projects/open", json(body));
			expect({ body, status: res.status, code: await code(res) }).toEqual({
				body,
				status: 403,
				code: "remote_route_forbidden",
			});
		}
		expect(daemon.projects.list().map((p) => p.dir)).toEqual(listed);
		const card = await remote("/api/projects/open", json({ path: dir }));
		expect(card.status).toBe(200);
		expect(((await card.json()) as { opened: boolean }).opened).toBe(false);
	});

	test("bundle export and import with a client path are refused", async () => {
		const out = await remote(
			`/api/projects/${doc.id}/bundle`,
			json({ out: join(root, "leak.fishcut") }),
		);
		expect(out.status).toBe(403);
		const imported = await remote(
			"/api/bundles/import",
			json({ bundle: join(root, "x.fishcut"), into: join(root, "into") }),
		);
		expect(imported.status).toBe(403);
		const language = await remote(
			`/api/projects/${doc.id}/language-version`,
			json({ language: "en", into: join(root, "en") }),
		);
		expect(language.status).toBe(403);
	});

	test("the provider list reaches the remote address without this Mac's model folders", async () => {
		const discovery = daemon.discovery;
		const list = discovery.list.bind(discovery);
		discovery.list = () =>
			list().map((p) => ({
				...p,
				config: { model_paths: { m: "/opt/models-marker/secret" } },
			}));
		try {
			const macResponse = await local("/api/providers");
			expect(macResponse.headers.get("cache-control")).toBe("no-store");
			const mac = await macResponse.text();
			expect(mac).toContain("/opt/models-marker/secret");
			const res = await remote("/api/providers");
			expect(res.status).toBe(200);
			expect(res.headers.get("cache-control")).toBe("no-store");
			const body = (await res.json()) as {
				providers: { config: { model_paths: object } }[];
			};
			expect(body.providers.length).toBeGreaterThan(0);
			expect(JSON.stringify(body)).not.toContain("/opt/models-marker");
			for (const p of body.providers) expect(p.config.model_paths).toEqual({});
		} finally {
			discovery.list = list;
		}
	});

	test("a colour lookup no open document uses is refused", async () => {
		const res = await remote(
			`/api/capcut-luts/file?path=${encodeURIComponent("Resources/Lut/x.cube")}`,
		);
		expect(res.status).toBe(403);
		expect(await code(res)).toBe("remote_route_forbidden");
	});
});

describe("project media by real path (every port)", () => {
	test("a link out of the project, a linked folder and a dot name are not served", async () => {
		for (const asset of ["escape", "escape_dir", "hidden"])
			for (const send of [local, remote]) {
				const res = await send(`/api/projects/${doc.id}/media/${asset}`);
				expect({ asset, status: res.status, code: await code(res) }).toEqual({
					asset,
					status: 404,
					code: "media_unavailable",
				});
			}
		const path = await local(`/api/projects/${doc.id}/media/escape/path`);
		expect(path.status).toBe(404);
		const peaks = await local(`/api/projects/${doc.id}/media/escape/peaks`);
		expect(peaks.status).toBe(404);
	});

	test("the project's own media is still served, whole and by range", async () => {
		const whole = await local(`/api/projects/${doc.id}/media/clip`);
		expect(whole.status).toBe(200);
		expect(whole.headers.get("content-type")).toBe("video/mp4");
		const part = await remote(`/api/projects/${doc.id}/media/clip`, {
			headers: { range: "bytes=0-99" },
		});
		expect(part.status).toBe(206);
		expect((await part.arrayBuffer()).byteLength).toBe(100);
	});
});

describe("the phone's flow on the remote address, without a token", () => {
	test("list, document, edit, undo, redo and the change stream", async () => {
		const page = await remote("/");
		expect(page.status).toBe(200);
		const list = (await (await remote("/api/projects")).json()) as {
			projects: { id: string }[];
		};
		expect(list.projects.map((p) => p.id)).toEqual([doc.id]);
		const read = await remote(`/api/projects/${doc.id}`);
		expect(read.status).toBe(200);

		const events = await remote(`/api/projects/${doc.id}/events`);
		expect(events.status).toBe(200);
		const reader = events.body?.getReader();
		const first = new TextDecoder().decode((await reader?.read())?.value);
		expect(first).toContain("hello");

		const edited = await remote(
			`/api/projects/${doc.id}/apply`,
			json({
				commands: [
					{ type: "segment.delete", params: { segment_id: "s-clip" } },
				],
				label: "휴대폰 편집",
			}),
		);
		expect(edited.status).toBe(200);
		const committed = new TextDecoder().decode((await reader?.read())?.value);
		expect(committed).toContain("committed");
		await reader?.cancel();
		const segments = () =>
			daemon.projects
				.get(doc.id)
				.doc.tracks.flatMap((t) => t.segments.map((s) => s.id));
		expect(segments()).toEqual([]);
		expect(
			(await remote(`/api/projects/${doc.id}/undo`, json({}))).status,
		).toBe(200);
		expect(segments()).toEqual(["s-clip"]);
		expect(
			(await remote(`/api/projects/${doc.id}/redo`, json({}))).status,
		).toBe(200);
		expect(
			(await remote(`/api/projects/${doc.id}/undo`, json({}))).status,
		).toBe(200);

		// the draft-write options stay socket-only on the remote address too
		const draftWrite = await remote(
			`/api/projects/${doc.id}/apply`,
			json({
				commands: [
					{ type: "segment.delete", params: { segment_id: "s-clip" } },
				],
				capcut: { backup: "none" },
			}),
		);
		expect(draftWrite.status).toBe(403);
	});
});

const CONVERSATION = "0b9d7c1e-3f2a-4c5d-8e6f-7a8b9c0d1e2f";
/** What Serve adds for the phone: the login of its user and the tailnet address the request came from. */
const TAILNET_HEADERS = {
	"tailscale-user-login": OWNER,
	"x-forwarded-for": ADDRESS.phone,
};
// a 1x1 PNG
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
	"base64",
);

/** A request the way Tailscale Serve hands over one from a tailnet user: the public Host and the identity header. */
function tailnet(path: string, init: RequestInit = {}) {
	return remote(path, {
		...init,
		headers: { ...TAILNET_HEADERS, ...init.headers },
	});
}

describe("a request from the same tailnet (the identity header Tailscale Serve adds, #2135, and the Mac's switch, #2155)", () => {
	const restores: (() => void)[] = [];
	/** The abort signal each prompt of the page carried into Pi (a switch turned off aborts it). */
	const promptSignals: (AbortSignal | undefined)[] = [];
	let promptTools: readonly ToolDefinition[] = [];
	let promptContinuation: Continuation | undefined;
	let promptOptions: PiSessionOptions | undefined;
	beforeAll(() => {
		// the phone has reached the address and the person turned its AI 작업실 on in Fishcut on the Mac
		daemon.tailnetDevices.observe(PHONE);
		daemon.tailnetDevices.setAi(PHONE.id, true);
		// Pi itself is not under test (no credentials, no model call): the host answers a fixed conversation
		const state = {
			messages: [{ role: "user", text: "질문", skills_read: ["local-story"] }],
			running: false,
			models: [{ id: "fake/review", label: "Fake review" }],
			model: null,
			error: null,
		};
		const catalog = {
			models: state.models,
			model: "fake/review",
			default_model: null,
		};
		const spy = <K extends keyof PiAgentHost>(
			name: K,
			value: unknown,
		): void => {
			const mock = spyOn(PiAgentHost.prototype, name);
			(
				mock as unknown as { mockImplementation(f: unknown): void }
			).mockImplementation(value as never);
			restores.push(() => mock.mockRestore());
		};
		spy("catalog", async () => catalog);
		spy("setDefaultModel", async () => catalog);
		spy("setDefaultThinkingLevel", async () => catalog);
		spy("conversations", async () => []);
		spy("newConversation", async () => ({
			...state,
			conversation_id: CONVERSATION,
		}));
		spy("state", async () => state);
		spy(
			"prompt",
			async (
				_id: string,
				_input: unknown,
				tools: readonly ToolDefinition[],
				_conversation: string,
				access?: AbortSignal,
				continuation?: Continuation,
				options?: PiSessionOptions,
			) => {
				promptSignals.push(access);
				promptTools = tools;
				promptContinuation = continuation;
				promptOptions = options;
				return { ...state, running: true };
			},
		);
		spy("cancel", async () => state);
		spy("ownsTurn", () => true);
		spy("isRunning", () => false);
		const resolve = spyOn(PiProductionApprovals.prototype, "resolve");
		resolve.mockImplementation(() => true);
		restores.push(() => resolve.mockRestore());
	});
	afterAll(() => {
		for (const restore of restores) restore();
	});

	const base = () => `/api/projects/${doc.id}`;
	/** The requests of the tailnet rows the phone's pages make; each one answers 200 with the proof. */
	const aiRequests = () =>
		[
			["GET", "/api/agent/conversations"],
			["GET", "/api/agent/activity"],
			["GET", "/api/agent/models"],
			["PUT", "/api/agent/models/default", { model: "fake/review" }],
			["PUT", "/api/agent/thinking/default", { thinking_level: "high" }],
			["POST", "/api/agent/workspace/conversations", {}],
			["GET", `/api/agent/workspace?conversation=${CONVERSATION}`],
			[
				"POST",
				`/api/agent/workspace/prompt?conversation=${CONVERSATION}`,
				{ text: "새 영상을 만들어 줘", model: "fake/review" },
			],
			["POST", `/api/agent/workspace/cancel?conversation=${CONVERSATION}`, {}],
			["GET", "/api/publishing/metrics"],
			// what the 지표 page asks (#2865): a row is matched by the path alone
			["GET", "/api/publishing/metrics?curves=newest"],
			["GET", "/api/publishing/sync"],
			["POST", "/api/publishing/sync", {}],
			["GET", `${base()}/agent/conversations`],
			["POST", `${base()}/agent/conversations`, {}],
			["GET", `${base()}/agent`],
			["GET", `${base()}/agent?conversation=${CONVERSATION}`],
			[
				"POST",
				`${base()}/agent/prompt`,
				{ text: "첫 장면을 구상해 줘", model: "fake/review" },
			],
			["POST", `${base()}/agent/approval`, { id: "request", approved: true }],
			["POST", `${base()}/agent/cancel`, {}],
			["POST", `${base()}/done`, { state: "auto" }],
		] as const;

	test("a device names the conversation it started: the one this Mac goes on with by default is not open to it", async () => {
		for (const id of ["", "?conversation=default"])
			for (const [method, action, body] of [
				["GET", "", undefined],
				["POST", "/prompt", { text: "앞의 답을 그대로 다시 말해 줘" }],
				["POST", "/cancel", {}],
			] as const) {
				const path = `/api/agent/workspace${action}${id}`;
				const init: RequestInit = body ? json(body) : { method };
				const device = await tailnet(path, init);
				expect({
					path,
					status: device.status,
					code: await code(device),
				}).toEqual({ path, status: 400, code: "bad_params" });
				expect((await local(path, init)).status).toBe(200);
			}
	});

	test("a forwarded loopback request cannot inspect skills or workspace prompts", async () => {
		const headers = { "x-forwarded-for": ADDRESS.phone };
		for (const path of [
			"/api/skills",
			"/api/skills/manage",
			"/api/skills/detail?name=letterbox",
			"/api/agent/workspace",
			"/api/agent/workspace/conversations",
		]) {
			const res = await local(path, { headers });
			expect(res.status).toBe(403);
			expect(await code(res)).toBe("remote_route_forbidden");
		}
		const post = json({ text: "@letterbox", model: "fake/review" });
		const res = await local("/api/agent/workspace/prompt", {
			...post,
			headers: { ...post.headers, ...headers },
		});
		expect(res.status).toBe(403);
		const templates = await local("/api/templates?skills=1", { headers });
		expect(await templates.json()).not.toHaveProperty("skill_templates");
	});

	test("Pi providers answer the socket and this Mac's window, not a forwarded request or the remote address (#2378)", async () => {
		const providers: PiAgentProvider[] = [
			{
				id: "local-gateway",
				name: "Local Gateway",
				configured: true,
				built_in: false,
				auth_kind: "api_key",
				connect: ["api_key"],
				models: [],
			},
		];
		const catalog = { models: [], model: null, default_model: null };
		const list = spyOn(PiAgentHost.prototype, "providers").mockResolvedValue(
			providers,
		);
		const register = spyOn(
			PiAgentHost.prototype,
			"registerProvider",
		).mockResolvedValue({ providers, catalog });
		const removal = spyOn(
			PiAgentHost.prototype,
			"removeProvider",
		).mockResolvedValue({ providers: [], catalog });
		try {
			const body = { id: "local-gateway", api_key: "never-returned" };
			const requests = (
				send: (path: string, init: RequestInit) => Promise<Response>,
			) => [
				send("/api/agent/providers", {}),
				send("/api/agent/providers", json(body)),
				send("/api/agent/providers/local-gateway", { method: "DELETE" }),
			];
			// the Unix socket reads and changes providers; no key value comes back
			const socket = (path: string, init: RequestInit) =>
				fetch(`http://localhost${path}`, { ...init, unix: daemon.socketPath });
			for (const res of await Promise.all(requests(socket))) {
				expect(res.status).toBe(200);
				expect(JSON.stringify(await res.json())).not.toContain(
					"never-returned",
				);
			}
			// this Mac's window may read the list but not change a provider: a window session's cookie could point a stored key at another address (#2464)
			const [windowList, windowRegister, windowRemoval] = await Promise.all(
				requests(local),
			);
			expect(windowList?.status).toBe(200);
			expect(JSON.stringify(await windowList?.json())).not.toContain(
				"never-returned",
			);
			for (const res of [windowRegister, windowRemoval]) {
				expect(res?.status).toBe(403);
				expect(res ? await code(res) : undefined).toBe("socket_only");
			}
			expect(list).toHaveBeenCalledTimes(2);
			expect(register).toHaveBeenCalledTimes(1);
			expect(removal).toHaveBeenCalledTimes(1);
			list.mockClear();
			register.mockClear();
			removal.mockClear();
			// a proxy header on the loopback Host is not this computer, and the remote address is refused outright
			const forwarded = (path: string, init: RequestInit) =>
				local(path, {
					...init,
					headers: { ...init.headers, "x-forwarded-for": ADDRESS.phone },
				});
			for (const send of [forwarded, remote, tailnet])
				for (const res of await Promise.all(requests(send))) {
					expect(res.status).toBe(403);
					expect(await code(res)).toBe("remote_route_forbidden");
				}
			expect(list).not.toHaveBeenCalled();
			expect(register).not.toHaveBeenCalled();
			expect(removal).not.toHaveBeenCalled();
			// a page of another origin carrying this Mac's credential never reaches a write: the port's browser check
			// (guard.ts `checkBrowserRequest`) refuses a foreign Origin and a cross-site fetch before any route runs
			const foreign: Record<string, string>[] = [
				{ origin: "https://evil.example" },
				{ origin: "http://127.0.0.1:1" },
				{ "sec-fetch-site": "cross-site" },
				{ "sec-fetch-site": "same-site" },
			];
			for (const headers of foreign)
				for (const res of await Promise.all([
					local("/api/agent/providers", { ...json(body), headers }),
					local("/api/agent/providers/local-gateway", {
						method: "DELETE",
						headers,
					}),
				])) {
					expect(res.status).toBe(403);
					expect(await code(res)).toMatch(/^forbidden_(origin|fetch_site)$/);
				}
			expect(register).not.toHaveBeenCalled();
			expect(removal).not.toHaveBeenCalled();
		} finally {
			list.mockRestore();
			register.mockRestore();
			removal.mockRestore();
		}
	});

	test("a model sign-in is for the socket and this Mac's window alone (#2590)", async () => {
		// a request that got through would sign in for real: listen on Pi's port and open the developer's browser
		const reached = new Error("the request got through");
		const start = spyOn(PiSignIn.prototype, "start").mockRejectedValue(reached);
		const cancel = spyOn(PiSignIn.prototype, "cancel").mockRejectedValue(
			reached,
		);
		try {
			const path = "/api/agent/sign-in";
			const requests = (
				send: (path: string, init: RequestInit) => Promise<Response>,
				headers: Record<string, string> = {},
			) => {
				const post = json({ provider: "openai" });
				return Promise.all([
					send(path, { headers }),
					send(path, { ...post, headers: { ...post.headers, ...headers } }),
					send(path, { method: "DELETE", headers }),
				]);
			};
			const forwarded = { "x-forwarded-for": ADDRESS.phone };
			for (const refused of [
				...(await requests(remote)),
				...(await requests(tailnet)),
				...(await requests(local, forwarded)),
			]) {
				expect(refused.status).toBe(403);
				expect(await code(refused)).toBe("remote_route_forbidden");
			}
			// a page of another origin with this Mac's credential cannot start or cancel one either
			const foreign: Record<string, string>[] = [
				{ origin: "https://evil.example" },
				{ "sec-fetch-site": "cross-site" },
			];
			for (const headers of foreign) {
				const [, ...writes] = await requests(local, headers);
				for (const refused of writes) {
					expect(refused.status).toBe(403);
					expect(await code(refused)).toMatch(
						/^forbidden_(origin|fetch_site)$/,
					);
				}
			}
			expect((await fetch(daemon.url + path)).status).toBe(401);
			expect(start).not.toHaveBeenCalled();
			expect(cancel).not.toHaveBeenCalled();
			const mine = await local(path);
			expect(await mine.json()).toEqual({ ok: true, sign_in: null });
		} finally {
			start.mockRestore();
			cancel.mockRestore();
		}
	});

	test("skill read receipts are local to the Mac, including requests on a shared conversation", async () => {
		const path = `${base()}/agent`;
		const messages = async (response: Response) => {
			expect(response.status).toBe(200);
			return (await response.json()).agent.messages;
		};
		const visible = [{ role: "user", text: "질문" }];
		expect(await messages(await local(path))).toEqual([
			{ ...visible[0], skills_read: ["local-story"] },
		]);
		for (const [suffix, init] of [
			["", {}],
			["/conversations", json({})],
			["/prompt", json({ text: "질문", model: "fake/review" })],
			["/cancel", json({})],
		] as const)
			expect(await messages(await tailnet(path + suffix, init))).toEqual(
				visible,
			);
		expect(
			await messages(
				await local(path, { headers: { "x-forwarded-for": ADDRESS.phone } }),
			),
		).toEqual(visible);
		expect(await messages(await local(path))).toEqual([
			{ ...visible[0], skills_read: ["local-story"] },
		]);
	});

	test("only a window on this computer is told the permission mode a new conversation starts in (#2572)", async () => {
		const path = "/api/agent/models";
		expect(await (await local(path)).json()).toMatchObject({
			default_permission_mode: "default",
		});
		for (const answer of [
			await tailnet(path),
			await local(path, { headers: { "x-forwarded-for": ADDRESS.phone } }),
		]) {
			expect(answer.status).toBe(200);
			expect(await answer.json()).not.toHaveProperty("default_permission_mode");
		}
	});

	test("only a prompt from this computer has the kit render tools, and only it and an allowed device the language version, even on the same project", async () => {
		const prompt = async (
			via: typeof local,
			headers: Record<string, string> = {},
		) => {
			const init = json({ text: "3D", model: "fake/review" });
			promptTools = [];
			const res = await via(`${base()}/agent/prompt`, {
				...init,
				headers: { ...init.headers, ...headers },
			});
			expect(res.status).toBe(200);
			// nor has any other the shell and the files of this Mac (#2565), nor its Claude Code (#2826)
			const here = via === local && !headers["x-forwarded-for"];
			expect(promptOptions).toMatchObject({
				onThisComputer: here,
				claudeCode: here,
			});
			const cli = (promptTools as readonly ToolDefinition[]).find(
				(t) => t.name === "fishcut_cli",
			);
			if (!cli) throw new Error("missing production CLI");
			return async (argv: string[]) =>
				(
					await cli.execute(
						"probe",
						{ argv },
						undefined,
						undefined,
						{} as ExtensionToolContext,
					)
				).details;
		};
		const onMac = await prompt(local);
		expect(JSON.stringify(await onMac([]))).toContain("visual3d.render");
		expect(JSON.stringify(await onMac([]))).toContain("create --lang");
		// this person's channel numbers (#2685) are read by a conversation of this computer only
		expect(JSON.stringify(await onMac([]))).toContain("publish report");
		// and so are the commands that name this person's posts (#2686)
		expect(JSON.stringify(await onMac([]))).toContain("publish join");
		const jobs = daemon.jobs.list().length;
		const open = daemon.projects.list().length;
		const onPhone = await prompt(tailnet);
		const byProxy = await prompt(local, { "x-forwarded-for": ADDRESS.phone });
		// a language version is a new video, which an allowed device may start (#2520, #2614); a proxy may not
		expect(JSON.stringify(await onPhone(["help"]))).toContain("create --lang");
		expect(JSON.stringify(await byProxy(["help"]))).not.toContain(
			"create --lang",
		);
		for (const argv of [
			["create", "--lang", "en"],
			["create", "--lang", "en", "--name", "Remote EN"],
		])
			expect(await byProxy(argv)).toMatchObject({
				ok: false,
				code: "new_project_not_available_here",
			});
		for (const offMac of [onPhone, byProxy]) {
			expect(JSON.stringify(await offMac(["help"]))).not.toContain("visual3d.");
			expect(JSON.stringify(await offMac(["help"]))).not.toContain(
				"publish report",
			);
			expect(await offMac(["publish", "report"])).toMatchObject({
				ok: false,
				code: "production_cli_error",
			});
			expect(JSON.stringify(await offMac(["help"]))).not.toContain(
				"publish join",
			);
			for (const argv of [
				["publish", "join", "youtube:AAAAAAAAAAA", "youtube:BBBBBBBBBBB"],
				["publish", "apart", "youtube:AAAAAAAAAAA"],
				["publish", "regroup", "youtube:AAAAAAAAAAA"],
			])
				expect(await offMac(argv)).toMatchObject({
					ok: false,
					code: "production_cli_error",
				});
			// a 새 판 is this Mac's to make, whoever may make a language version (#2614)
			expect(JSON.stringify(await offMac(["help"]))).not.toContain("--edition");
			for (const argv of [
				["create", "--edition"],
				["create", "--edition", "--name", "Remote edition"],
				["create", "--lang", "en", "--edition"],
			])
				expect(await offMac(argv)).toMatchObject({
					ok: false,
					code: "new_project_not_available_here",
				});
			for (const [job, params] of [
				["visual3d.render", { cuts: "cuts.json" }],
				["visual3d.regenerate_cut", { segment_id: "s" }],
			] as const) {
				expect(
					await offMac([
						"job",
						job,
						"--params",
						JSON.stringify({ ...params, model: "blocks-eevee" }),
					]),
				).toMatchObject({ ok: false, code: "production_cli_error" });
			}
		}
		expect(daemon.jobs.list().length).toBe(jobs);
		expect(daemon.projects.list().length).toBe(open);
		expect(JSON.stringify(await (await prompt(local))(["--help"]))).toContain(
			"visual3d.regenerate_cut",
		);
	});

	test("a new video from an allowed device: Pi makes the project in the daemon's folder, with the tools and the grant of a remote prompt (#2520)", async () => {
		const prompt = () =>
			tailnet(
				`/api/agent/workspace/prompt?conversation=${CONVERSATION}`,
				json({ text: "고양이 쇼츠를 만들어 줘", model: "fake/review" }),
			);
		const run = async (
			tools: readonly ToolDefinition[],
			name: string,
			input: object,
		) => {
			const tool = tools.find((t) => t.name === name);
			if (!tool) throw new Error(`missing ${name}`);
			return (
				await tool.execute(
					"probe",
					input,
					undefined,
					undefined,
					{} as ExtensionToolContext,
				)
			).details as { ok?: boolean; code?: string; project_id?: string };
		};
		const before = daemon.projects.list().map((p) => p.id);
		const res = await prompt();
		expect(res.status).toBe(200);
		// what was read of an installed skill stays on the Mac, as in a project's conversation
		expect((await res.json()).agent.messages).toEqual([
			{ role: "user", text: "질문" },
		]);
		expect(promptTools.map((t) => t.name).sort()).toEqual([
			"fishcut_guide",
			"project_create",
		]);
		// no installed skill is readable from the device
		expect(
			await run(promptTools, "fishcut_guide", { skill: "local-story" }),
		).toMatchObject({ ok: false, code: "guide_unavailable" });
		// the turn has no shell and no files of this Mac (#2565), and its Claude Code does not answer it (#2826)
		expect(promptOptions).toMatchObject({
			onThisComputer: false,
			claudeCode: false,
		});
		const continuation = promptContinuation;
		// the answer belongs to the device: the Mac's switch ends it
		const signal = promptSignals.at(-1);
		expect(signal?.aborted).toBe(false);
		// a name is only a name: the folder is the daemon's own, whatever the model writes
		const made = await run(promptTools, "project_create", { name: ".." });
		expect(made.ok).toBe(true);
		const id = made.project_id ?? "";
		expect(before).not.toContain(id);
		try {
			expect(dirname(daemon.projects.get(id).dir)).toBe(
				realpathSync(daemon.projectsRoot),
			);
			// the request goes on there with what a prompt of the same device in a project has: no kit render
			const next = continuation?.(id);
			if (!next || !("tools" in next)) throw new Error("no project turn");
			expect(next).toMatchObject({ onThisComputer: false, claudeCode: false });
			for (const localOnly of [
				"bash_background",
				"bash_status",
				"bash_stop",
				"subagent_run",
			])
				expect(next.tools.map((t) => t.name)).not.toContain(localOnly);
			const help = JSON.stringify(
				await run(next.tools, "fishcut_cli", { argv: ["help"] }),
			);
			expect(help).toContain("apply");
			expect(help).not.toContain("visual3d.");
			expect(help).toContain("create --lang");
			expect(help).not.toContain("publish report");
			expect(help).not.toContain("publish join");
			expect(help).not.toContain("--edition");
			// and never in a project this request did not make
			expect(continuation?.(doc.id)).toBeUndefined();
			expect((await setSwitch(PHONE.id, false)).status).toBe(200);
			expect(signal?.aborted).toBe(true);
			expect(await code(await prompt())).toBe("tailnet_device_not_allowed");
		} finally {
			await setSwitch(PHONE.id, true);
			daemon.projects.close(id);
		}
	});

	// whether the post is known or not, so that a device learns of no post by asking (#2793)
	test("an allowed device's prompt names no picked post and no reference", async () => {
		const before = promptSignals.length;
		for (const picked of [
			{ post: "instagram:known-looking" },
			{ post: "no such post" },
			// nor by the channel and period it is looked at with: no answer tells it what the channel holds
			{ post: "instagram:known-looking", channel: "ch_other", days: 28 },
			// nor a post of 둘러보기 (#2857), whatever the id looks like
			{ reference: "youtube:knownlooking" },
			{ reference: "no such row" },
		]) {
			const res = await tailnet(
				`/api/agent/workspace/prompt?conversation=${CONVERSATION}`,
				json({ text: "이 영상 어땠어", model: "fake/review", ...picked }),
			);
			expect([res.status, await code(res)]).toEqual([
				403,
				"remote_route_forbidden",
			]);
		}
		expect(promptSignals).toHaveLength(before);
	});

	test("where Pi works: only the open projects, what each does and the approval it waits for, as a read", async () => {
		const running = [
			{
				id: doc.id,
				conversation: "default",
				action: {
					id: "a",
					tool: "fishcut_cli",
					operation: "frames",
					status: "running",
				},
			},
			// the conversation of a new video and a project that was closed meanwhile are not videos of the list
			{ id: "fishcut:workspace", conversation: CONVERSATION },
			{ id: "closed-project", conversation: "default" },
		];
		const activity = spyOn(PiAgentHost.prototype, "activity");
		(
			activity as unknown as { mockImplementation(f: unknown): void }
		).mockImplementation(() => running);
		const approval = {
			id: "request",
			model: "veo-3.1",
			operation: "video.generate",
			max_cost_usd: 0.42,
		} as const;
		const pending = spyOn(
			PiProductionApprovals.prototype,
			"pending",
		).mockImplementation((id) => (id === doc.id ? approval : undefined));
		try {
			const res = await tailnet("/api/agent/activity");
			expect(res.status).toBe(200);
			expect(res.headers.get("cache-control")).toBe("no-store");
			expect(await res.json()).toEqual({
				ok: true,
				activity: [
					{
						project_id: doc.id,
						conversation_id: "default",
						action: running[0]?.action,
						pending_approval: approval,
					},
				],
			});
		} finally {
			activity.mockRestore();
			pending.mockRestore();
		}
		expect(await (await tailnet("/api/agent/activity")).json()).toEqual({
			ok: true,
			activity: [],
		});
	});

	test("the 지표 screen's picture of a post: the stored file with the proof, nothing without it, no other file", async () => {
		const dir = join(daemon.dataDir, "publishing", "pictures");
		mkdirSync(dir, { recursive: true });
		const file = `${"a".repeat(32)}.png`;
		writeFileSync(join(dir, file), PNG);
		const path = `/api/publishing/pictures/${file}`;
		const seen = await tailnet(path);
		expect(seen.status).toBe(200);
		expect(Buffer.from(await seen.arrayBuffer()).equals(PNG)).toBe(true);
		expect(await code(await remote(path))).toBe("remote_route_forbidden");
		for (const name of [
			"..%2F..%2Ftailnet-devices.json",
			"tailnet-devices.json",
			`${"b".repeat(32)}.png`,
		])
			expect((await tailnet(`/api/publishing/pictures/${name}`)).status).toBe(
				404,
			);
	});

	test("the requests of the tailnet rows pass with the header and are refused without it", async () => {
		for (const [method, path, body] of aiRequests()) {
			const init: RequestInit = {
				...(body === undefined ? {} : json(body)),
				method,
			};
			const without = await remote(path, init);
			expect({ method, path, status: without.status }).toEqual({
				method,
				path,
				status: 403,
			});
			expect(await code(without)).toBe("remote_route_forbidden");
			const withHeader = await tailnet(path, init);
			expect({
				method,
				path,
				status: withHeader.status,
				body: withHeader.status === 200 ? undefined : await withHeader.text(),
			}).toEqual({ method, path, status: 200, body: undefined });
		}
	});

	test("a device the Mac turns off while its request is still arriving is refused (#2714)", async () => {
		for (const [method, path, sent] of aiRequests()) {
			// a row that takes nothing from its body does not wait for it
			if (sent === undefined || Object.keys(sent).length === 0) continue;
			const answer = await turnedOffMidway(daemon, PHONE.id, sent, (body) =>
				tailnet(path, { ...json({}), method, body }),
			);
			expect({ method, path, code: await code(answer) }).toEqual({
				method,
				path,
				code: "tailnet_device_not_allowed",
			});
		}
	});

	/** Two connected channels a sync reads without their platform; `read` says which it has read so far. */
	async function withChannels(
		run: (names: string[], read: () => string[]) => Promise<void>,
	) {
		const names = ["fixture-a", "fixture-b"];
		for (const id of names)
			daemon.publisher.store.saveChannel({
				id,
				platform: "youtube",
				name: id,
				createdAt: "2026-10-01T00:00:00.000Z",
			});
		const sync = spyOn(daemon.publisher, "syncChannel").mockImplementation(
			async (channelId) => ({
				channelId,
				platform: "youtube",
				name: channelId,
				attemptedAt: "2026-10-01T00:00:00.000Z",
				status: "synced",
				listed: 3,
				added: 1,
				observed: 3,
				errors: [],
			}),
		);
		try {
			await run(names, () => sync.mock.calls.map(([id]) => id));
		} finally {
			sync.mockRestore();
			for (const id of names) daemon.publisher.store.removeChannel(id);
		}
	}

	test("a device's 동기화 reads every channel; one by its name is this Mac's to ask for (#2719)", async () => {
		await withChannels(async (names, read) => {
			const one = json({ channel: "fixture-a" });
			const refused = await tailnet("/api/publishing/sync", one);
			expect(await code(refused)).toBe("remote_route_forbidden");
			expect(read()).toEqual([]);
			const all = await tailnet("/api/publishing/sync", json({}));
			expect((await all.json()).results).toMatchObject(
				names.map((channelId) => ({ channelId, status: "synced", added: 1 })),
			);
			expect(read()).toEqual(names);
			// the window of this Mac may name one
			expect((await local("/api/publishing/sync", one)).status).toBe(200);
			expect(read()).toEqual([...names, "fixture-a"]);
		});
	});

	test("a device the Mac turns off while its 동기화 is still arriving reads no channel (#2719)", async () => {
		await withChannels(async (_, read) => {
			const path = "/api/publishing/sync";
			const answer = await turnedOffMidway(daemon, PHONE.id, {}, (body) =>
				tailnet(path, { ...json({}), body }),
			);
			expect(await code(answer)).toBe("tailnet_device_not_allowed");
			expect(read()).toEqual([]);
		});
	});

	test("an empty or blank header, a Funnel request and a connection from a LAN address are not a tailnet", async () => {
		const path = `${base()}/agent`;
		const notTailnet: Record<string, string>[] = [
			{ "tailscale-user-login": "" },
			{ "tailscale-user-login": "   " },
			{ "tailscale-funnel-request": "?1" },
			{
				"tailscale-user-login": "x@example.com",
				"tailscale-funnel-request": "?1",
			},
			{ "tailscale-user-name": "Someone" },
		];
		for (const headers of notTailnet) {
			const res = await remote(path, { headers });
			expect({ headers, status: res.status, code: await code(res) }).toEqual({
				headers,
				status: 403,
				code: "remote_route_forbidden",
			});
		}
		// only a connection from this computer's loopback counts: Serve proxies from there, a LAN client does not
		const request = (header?: string) =>
			new Request(`http://${HOST}/`, {
				headers: header ? { "tailscale-user-login": header } : {},
			});
		expect(tailnetRequest(request("a@example.com"), "127.0.0.1")).toBe(true);
		expect(tailnetRequest(request("a@example.com"), "::1")).toBe(true);
		expect(tailnetRequest(request("a@example.com"), "::ffff:127.0.0.1")).toBe(
			true,
		);
		expect(tailnetRequest(request("a@example.com"), "192.168.0.7")).toBe(false);
		expect(tailnetRequest(request("a@example.com"), "100.64.0.9")).toBe(false);
		expect(tailnetRequest(request("a@example.com"), undefined)).toBe(false);
		expect(tailnetRequest(request(), "127.0.0.1")).toBe(false);
	});

	test("every other route stays refused with the header: jobs, publishing, paths, keys, settings, phones", async () => {
		const open = new Set(
			[...REMOTE_ROUTES, ...TAILNET_ROUTES].map((r) => `${r.method} ${r.path}`),
		);
		const outside: string[] = [];
		for (const pattern of ROUTES) {
			if (open.has(pattern)) continue;
			const { method, path } = concrete(pattern);
			outside.push(pattern);
			const res = await tailnet(path, {
				method,
				...(method === "GET" ? {} : { body: "{}" }),
			});
			expect({ pattern, status: res.status, code: await code(res) }).toEqual({
				pattern,
				status: 403,
				code: "remote_route_forbidden",
			});
		}
		expect(outside.length).toBeGreaterThan(100);
		// named on purpose: a provider of the models, a job by its id, the paid GIPHY import
		for (const pattern of [
			"POST /api/agent/providers",
			"DELETE /api/agent/providers/:id",
			"GET /api/projects/:id/jobs",
			"GET /api/jobs/:id",
			"POST /api/jobs/:id/cancel",
			"POST /api/projects/:id/giphy/import",
			"POST /api/shutdown",
			"PUT /api/keys/:name",
			// the 지표 screen reads and syncs; nothing publishes or changes a channel (#2520, #2719)
			"GET /api/publishing",
			"GET /api/publishing/sync/insights/:channel",
			"POST /api/publishing/channels/:id/disconnect",
			"GET /api/agent/workspace/conversations",
			// 레퍼런스 찾기: a project by its folder, every account at once, a candidate's styles and the datasets (#2717)
			"POST /api/discover/link",
			"POST /api/discover/accounts/refresh",
			"POST /api/discover/candidates/:id/tag",
			"POST /api/discover/candidates/:id/untag",
			"GET /api/discover/datasets",
			"GET /api/discover/datasets/:id/rows/:row/picture",
			"POST /api/discover/datasets",
			"POST /api/discover/datasets/:id/pictures",
		])
			expect(outside).toContain(pattern);
	});

	test("every job but the download of a reference, publishing and a path in a body are refused with the header", async () => {
		for (const type of ["publish.review", "publish.upload", "export.render"]) {
			const res = await tailnet(
				`${base()}/jobs`,
				json({ type, params: { confirm_paid: true } }),
			);
			expect(res.status).toBe(403);
			expect(await code(res)).toBe("remote_route_forbidden");
		}
		const dir = daemon.projects.list().map((p) => p.dir)[0] ?? "";
		for (const body of [
			{ path: otherDir },
			{ path: join(root, "new"), create: true },
			{ path: dir, create: true },
		]) {
			const res = await tailnet("/api/projects/open", json(body));
			expect({ body, status: res.status }).toEqual({ body, status: 403 });
		}
		const bundle = await tailnet(
			`${base()}/bundle`,
			json({ out: join(root, "leak.fishcut") }),
		);
		expect(bundle.status).toBe(403);
	});

	test("the header does not make the loopback Host's requests need less than a token", async () => {
		const res = await fetch(`${daemon.url}${base()}/agent`, {
			headers: TAILNET_HEADERS,
		});
		expect(res.status).toBe(401);
	});

	test("the attachment is the phone's checked byte upload, and the page registers the asset itself", async () => {
		const assets = () => daemon.projects.get(doc.id).doc.assets.length;
		const before = assets();
		const upload = (name: string, bytes: BodyInit, query = "") =>
			tailnet(`${base()}/import?name=${encodeURIComponent(name)}${query}`, {
				method: "POST",
				headers: {
					origin: ORIGIN,
					"content-type": "application/octet-stream",
				},
				body: bytes,
			});
		const status = async (res: Response) => ({
			status: res.status,
			code: await code(res),
		});
		// without the header it is refused like before
		const bare = await remote(`${base()}/import?name=a.png`, {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: PNG,
		});
		expect(await status(bare)).toEqual({
			status: 403,
			code: "remote_route_forbidden",
		});
		// a name that is a path, a type that is not a photo or video, a reference, a second query
		expect((await upload("../outside.png", PNG)).status).toBe(400);
		expect((await upload("sound.wav", PNG)).status).toBe(415);
		expect((await upload("playlist.png", "#EXTM3U")).status).toBe(415);
		expect((await upload("ref.mp4", PNG, "&as=reference")).status).toBe(400);
		expect((await upload("a.png", PNG, "&path=/etc/passwd")).status).toBe(400);
		const wrongType = await tailnet(`${base()}/import?name=a.png`, {
			method: "POST",
			headers: { origin: ORIGIN, "content-type": "image/png" },
			body: PNG,
		});
		expect(wrongType.status).toBe(400);
		expect(assets()).toBe(before);
		const added = await upload("image.png", PNG);
		const answer = (await added.json()) as {
			kind: string;
			asset: { kind: string };
			asset_id?: string;
		};
		expect(added.status, JSON.stringify(answer)).toBe(200);
		expect(answer.kind).toBe("image");
		expect(answer.asset.kind).toBe("image");
		// the bytes are in the project, the asset is not: the page adds it with `apply`
		expect(answer.asset_id).toBeUndefined();
		expect(assets()).toBe(before);
	});

	// The device, the login and the switch (#2155). Every request below carries what Serve adds for the device at
	// `address`; the fake tailnet answers for it and counts the questions.
	const from = (address: string, login = OWNER) => ({
		"tailscale-user-login": login,
		"x-forwarded-for": address,
	});
	const asLaptop = from(ADDRESS.laptop);
	const setSwitch = (id: string, enabled: boolean) =>
		local(`/api/tailnet-devices/${id}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ ai_enabled: enabled }),
		});
	const refusals = async (headers: Record<string, string>) => {
		const seen: { method: string; path: string; code?: string }[] = [];
		for (const [method, path, body] of aiRequests()) {
			const res = await remote(path, {
				...(body === undefined ? {} : json(body)),
				method,
				headers: {
					...headers,
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
			});
			seen.push({
				method,
				path,
				...(res.status === 200
					? {}
					: { code: `${res.status} ${await code(res)}` }),
			});
		}
		return seen;
	};
	const allWith = (value: string | undefined) =>
		aiRequests().map(([method, path]) => ({
			method,
			path,
			...(value === undefined ? {} : { code: value }),
		}));
	const reset = () => {
		tailnetLookup.owners = OWNER;
		tailnetLookup.broken = false;
		tailnetLookup.asked.length = 0;
	};

	test("a device of the Mac's login is listed and on from its first visit; one the person turns off is refused until it is on again", async () => {
		reset();
		expect(await refusals(asLaptop)).toEqual(allWith(undefined));
		expect((await setSwitch(LAPTOP.id, false)).status).toBe(200);
		expect(await refusals(asLaptop)).toEqual(
			allWith("403 tailnet_device_not_allowed"),
		);
		// the attachment too
		const upload = () =>
			remote(`${base()}/import?name=a.png`, {
				method: "POST",
				headers: {
					...asLaptop,
					origin: ORIGIN,
					"content-type": "application/octet-stream",
				},
				body: PNG,
			});
		expect(await code(await upload())).toBe("tailnet_device_not_allowed");
		// the Mac's list has it, off, under its name
		const listed = await (await local("/api/tailnet-devices")).json();
		expect(
			listed.devices.find((d: { id: string }) => d.id === LAPTOP.id),
		).toMatchObject({
			name: LAPTOP.name,
			ai_enabled: false,
		});
		expect(JSON.stringify(listed)).not.toContain(OWNER);
		expect((await setSwitch(LAPTOP.id, true)).status).toBe(200);
		expect(await refusals(asLaptop)).toEqual(allWith(undefined));
		expect((await upload()).status).toBe(200);
		expect((await setSwitch(LAPTOP.id, false)).status).toBe(200);
		expect(await refusals(asLaptop)).toEqual(
			allWith("403 tailnet_device_not_allowed"),
		);
		expect(await code(await upload())).toBe("tailnet_device_not_allowed");
	});

	test("another login on the same tailnet is refused and is not recorded", async () => {
		reset();
		const guest = from(ADDRESS.stranger, STRANGER.login);
		expect(await refusals(guest)).toEqual(
			allWith("403 tailnet_login_not_allowed"),
		);
		expect(daemon.tailnetDevices.list().map((d) => d.id)).not.toContain(
			STRANGER.id,
		);
		const status = await remote("/api/tailnet/device", { headers: guest });
		expect(await status.json()).toEqual({ ok: true, state: "login_mismatch" });
	});

	test("the header and the address have to say the same login", async () => {
		reset();
		// the owner's header on the guest's address, and the guest's header on the owner's address
		for (const headers of [
			from(ADDRESS.stranger, OWNER),
			from(ADDRESS.phone, STRANGER.login),
		]) {
			expect(await refusals(headers)).toEqual(
				allWith("403 tailnet_unverified"),
			);
		}
		expect(daemon.tailnetDevices.list().map((d) => d.id)).not.toContain(
			STRANGER.id,
		);
	});

	test("an address that is not exactly one address is refused without asking Tailscale", async () => {
		reset();
		for (const address of [
			"",
			`${ADDRESS.phone}, ${ADDRESS.laptop}`,
			`${ADDRESS.phone},`,
			"phone.example.ts.net",
			"999.1.1.1",
			`${ADDRESS.phone}:443`,
			"-h",
		]) {
			const headers: Record<string, string> = {
				"tailscale-user-login": OWNER,
				...(address ? { "x-forwarded-for": address } : {}),
			};
			expect({ address, seen: await refusals(headers) }).toEqual({
				address,
				seen: allWith("403 tailnet_unverified"),
			});
			const status = await remote("/api/tailnet/device", { headers });
			expect(await status.json()).toEqual({ ok: true, state: "unverified" });
		}
		expect(tailnetLookup.asked).toEqual([]);
	});

	test("a lookup that cannot answer, an unknown address or no owner refuses and never opens", async () => {
		reset();
		tailnetLookup.broken = true;
		const logged = spyOn(console, "error").mockImplementation(() => {});
		try {
			expect(await refusals(TAILNET_HEADERS)).toEqual(
				allWith("403 tailnet_unverified"),
			);
			expect(await refusals(TAILNET_HEADERS)).toEqual(
				allWith("403 tailnet_unverified"),
			);
			// both rounds of refusals, at most one line in the log (a page asks every few seconds)
			expect(logged.mock.calls.length).toBeLessThanOrEqual(1);
		} finally {
			logged.mockRestore();
		}
		reset();
		tailnetLookup.owners = undefined;
		expect(await refusals(TAILNET_HEADERS)).toEqual(
			allWith("403 tailnet_unverified"),
		);
		reset();
		expect(await refusals(from("100.64.0.99"))).toEqual(
			allWith("403 tailnet_unverified"),
		);
		// and the same request works again as soon as the lookup does
		reset();
		expect(await refusals(TAILNET_HEADERS)).toEqual(allWith(undefined));
	});

	test("a request without proof asks nobody, not even for the status", async () => {
		reset();
		const noProof: Record<string, string>[] = [
			{},
			{ "x-forwarded-for": ADDRESS.phone },
			{ "tailscale-user-login": "" },
			{ ...TAILNET_HEADERS, "tailscale-funnel-request": "?1" },
		];
		for (const headers of noProof) {
			const res = await remote("/api/tailnet/device", { headers });
			expect({ headers, body: await res.json() }).toEqual({
				headers,
				body: { ok: true, state: "no_identity" },
			});
			expect((await remote(`${base()}/agent`, { headers })).status).toBe(403);
		}
		// the Mac's own window has no tailnet proof either
		const mac = await local("/api/tailnet/device", {
			headers: TAILNET_HEADERS,
		});
		expect(await mac.json()).toEqual({ ok: true, state: "no_identity" });
		expect(tailnetLookup.asked).toEqual([]);
	});

	test("the status tells the page whether its device may show the AI 작업실", async () => {
		reset();
		const status = async (headers: Record<string, string>) => {
			const res = await remote("/api/tailnet/device", { headers });
			expect(res.headers.get("cache-control")).toBe("no-store");
			return res.json();
		};
		expect(await status(TAILNET_HEADERS)).toEqual({
			ok: true,
			state: "allowed",
			device: { name: PHONE.name },
		});
		expect(await status(asLaptop)).toEqual({
			ok: true,
			state: "device_off",
			device: { name: LAPTOP.name },
		});
		// the name of a device is shown only to that device's owner
		const guest = await status(from(ADDRESS.stranger, STRANGER.login));
		expect(JSON.stringify(guest)).not.toContain(STRANGER.name);
	});

	test("a device that was turned off loses the running answer at once, and a turn-on gives a fresh signal", async () => {
		reset();
		const prompt = () =>
			remote(`${base()}/agent/prompt`, {
				...json({ text: "계속 구상해 줘", model: "fake/review" }),
				headers: { ...TAILNET_HEADERS, "content-type": "application/json" },
			});
		expect((await prompt()).status).toBe(200);
		const running = promptSignals.at(-1);
		expect(running?.aborted).toBe(false);
		// another device's switch does not touch it
		expect((await setSwitch(LAPTOP.id, false)).status).toBe(200);
		expect(running?.aborted).toBe(false);
		expect((await setSwitch(PHONE.id, false)).status).toBe(200);
		expect(running?.aborted).toBe(true);
		expect(await code(await prompt())).toBe("tailnet_device_not_allowed");
		expect((await setSwitch(PHONE.id, true)).status).toBe(200);
		expect((await prompt()).status).toBe(200);
		const next = promptSignals.at(-1);
		expect(next).not.toBe(running);
		expect(next?.aborted).toBe(false);
	});

	test("the switch is the Mac's: a device cannot read the list or turn itself on, from the remote address or a proxy", async () => {
		reset();
		const put = (headers: Record<string, string>, body: unknown) =>
			fetch(`${daemon.url}/api/tailnet-devices/${LAPTOP.id}`, {
				method: "PUT",
				headers: { "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
			});
		// on the remote address with or without the proof and the credential: not on either list
		for (const headers of [
			{},
			asLaptop,
			{ ...asLaptop, authorization: `Bearer ${token}` },
		]) {
			const res = await put(
				{ host: HOST, origin: ORIGIN, ...headers },
				{ ai_enabled: true },
			);
			expect({ headers, status: res.status, code: await code(res) }).toEqual({
				headers,
				status: 403,
				code: "remote_route_forbidden",
			});
			const list = await remote("/api/tailnet-devices", { headers });
			expect(list.status).toBe(403);
		}
		// on this computer's port with the token but through a proxy that says so
		for (const via of [asLaptop, { "x-forwarded-for": ADDRESS.laptop }]) {
			const res = await put(
				{ authorization: `Bearer ${token}`, ...via },
				{ ai_enabled: true },
			);
			expect({ via, status: res.status, code: await code(res) }).toEqual({
				via,
				status: 403,
				code: "tailnet_management_local_only",
			});
		}
		expect(daemon.tailnetDevices.aiEnabled(LAPTOP.id)).toBe(false);
		// the Mac's own window can, and only with exactly the one boolean
		const bad = async (body: unknown) =>
			(await put({ authorization: `Bearer ${token}` }, body)).status;
		expect(await bad({})).toBe(400);
		expect(await bad({ ai_enabled: "yes" })).toBe(400);
		expect(await bad({ ai_enabled: true, name: "renamed" })).toBe(400);
		expect(
			(
				await local("/api/tailnet-devices/nNoSuchDevice", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ ai_enabled: true }),
				})
			).status,
		).toBe(404);
		expect(daemon.tailnetDevices.aiEnabled(LAPTOP.id)).toBe(false);
	});

	test("a tailnet row that reaches the router without the grant is refused there too", async () => {
		const noContext = {} as RouteContext;
		for (const [method, path, body] of aiRequests()) {
			const res = await dispatch(
				new Request(`http://${HOST}${path}`, {
					...(body === undefined ? {} : json(body)),
					method,
				}),
				noContext,
				false,
				true,
			);
			expect({
				method,
				path,
				status: res.status,
				code: await code(res),
			}).toEqual({
				method,
				path,
				status: 403,
				code: "remote_route_forbidden",
			});
		}
		const upload = await dispatch(
			new Request(`http://${HOST}${base()}/import?name=a.png`, {
				method: "POST",
				body: PNG,
			}),
			noContext,
			false,
			true,
		);
		expect(await code(upload)).toBe("remote_route_forbidden");
	});
});

describe("the tailnet device list (tailnet-devices.json)", () => {
	const dirs: string[] = [];
	const fresh = () => {
		const dir = mkdtempSync(join("/tmp", "fc-tailnet-devices."));
		dirs.push(dir);
		return dir;
	};
	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});
	const stored = (dir: string) =>
		JSON.parse(readFileSync(join(dir, "tailnet-devices.json"), "utf8")) as {
			devices: { id: string; ai_enabled: boolean; last_seen: string }[];
		};

	test("a new device is on, the switch survives a restart, and the file is private", () => {
		const dir = fresh();
		const devices = new TailnetDevices(dir);
		// not seen yet: nothing is allowed
		expect(devices.aiEnabled(PHONE.id)).toBe(false);
		devices.observe(PHONE);
		expect(devices.aiEnabled(PHONE.id)).toBe(true);
		expect(statSync(join(dir, "tailnet-devices.json")).mode & 0o777).toBe(
			0o600,
		);
		// seeing it again does not turn anything on or off
		devices.observe({ ...PHONE, name: "renamed-phone" });
		expect(devices.aiEnabled(PHONE.id)).toBe(true);
		const again = new TailnetDevices(dir);
		expect(again.aiEnabled(PHONE.id)).toBe(true);
		expect(again.list().map((d) => d.name)).toEqual(["renamed-phone"]);
		again.setAi(PHONE.id, false);
		// one the person turned off stays off: after a restart, and when it visits again
		const off = new TailnetDevices(dir);
		expect(off.aiEnabled(PHONE.id)).toBe(false);
		off.observe(PHONE);
		expect(off.aiEnabled(PHONE.id)).toBe(false);
		expect(() => again.setAi("nNoSuchDevice", true)).toThrow();
	});

	test("a visit is written at most once a minute, a new device or a new name at once", () => {
		const dir = fresh();
		let clock = Date.parse("2026-12-09T09:00:00Z");
		const devices = new TailnetDevices(dir, () => clock);
		devices.observe(PHONE);
		const first = stored(dir).devices[0]?.last_seen;
		clock += 10_000;
		devices.observe(PHONE);
		expect(stored(dir).devices[0]?.last_seen).toBe(first);
		expect(devices.list()[0]?.last_seen).not.toBe(first);
		clock += 61_000;
		devices.observe(PHONE);
		expect(stored(dir).devices[0]?.last_seen).not.toBe(first);
		clock += 1000;
		devices.observe({ ...PHONE, name: "new-name" });
		expect(stored(dir).devices[0]).toMatchObject({ name: "new-name" });
		devices.observe(LAPTOP);
		expect(stored(dir).devices.map((d) => d.id)).toContain(LAPTOP.id);
	});

	test("a damaged or unreadable file leaves every device off and is kept for a look", () => {
		for (const text of [
			"not json",
			"{}",
			'{"schema":1,"devices":[{"id":"x","ai_enabled":"yes"}]}',
			'{"schema":2,"devices":[]}',
			'{"schema":1,"starts_on":"no","devices":[]}',
		]) {
			const dir = fresh();
			writeFileSync(join(dir, "tailnet-devices.json"), text);
			const devices = new TailnetDevices(dir);
			expect(devices.list()).toEqual([]);
			expect(devices.aiEnabled("x")).toBe(false);
			expect(
				readFileSync(join(dir, "tailnet-devices.json.damaged"), "utf8"),
			).toBe(text);
			// and it starts a new list, with every device off: which ones the person had turned off is lost
			devices.observe(PHONE);
			expect(devices.aiEnabled(PHONE.id)).toBe(false);
			// also after restarts, for a device that had not visited yet; one the person turns on stays on
			new TailnetDevices(dir);
			const later = new TailnetDevices(dir);
			later.observe(LAPTOP);
			expect(later.aiEnabled(LAPTOP.id)).toBe(false);
			later.setAi(LAPTOP.id, true);
			const last = new TailnetDevices(dir);
			expect(last.aiEnabled(LAPTOP.id)).toBe(true);
			expect(last.aiEnabled(PHONE.id)).toBe(false);
		}
		// a path that cannot be read as a file
		const dir = fresh();
		mkdirSync(join(dir, "tailnet-devices.json"));
		const unreadable = new TailnetDevices(dir);
		expect(unreadable.aiEnabled(PHONE.id)).toBe(false);
		expect(unreadable.list()).toEqual([]);
	});

	test("a damaged file whose replacement cannot be written keeps every device off after a restart (#2262)", () => {
		const dir = fresh();
		const file = join(dir, "tailnet-devices.json");
		writeFileSync(file, "not json");
		const write = spyOn(storage, "atomicWriteFile").mockImplementation(() => {
			throw new Error("ENOSPC: no space left on device");
		});
		try {
			new TailnetDevices(dir);
			expect(write).toHaveBeenCalled();
		} finally {
			write.mockRestore();
		}
		// the damaged file is still in its place, so the next run does not take this for a first start
		expect(readFileSync(file, "utf8")).toBe("not json");
		const next = new TailnetDevices(dir);
		next.observe(PHONE);
		expect(next.aiEnabled(PHONE.id)).toBe(false);
		expect(stored(dir)).toMatchObject({ starts_on: false });
		expect(readFileSync(`${file}.damaged`, "utf8")).toBe("not json");
	});

	test("the list is bounded: the oldest device that is on makes room, one the person turned off never does", () => {
		const dir = fresh();
		let clock = Date.parse("2026-12-09T09:00:00Z");
		const devices = new TailnetDevices(dir, () => clock);
		const make = (n: number): TailnetDevice => ({
			id: `nDevice${n}`,
			name: `device-${n}`,
			login: OWNER,
		});
		devices.observe(make(0));
		devices.setAi("nDevice0", false);
		for (let n = 1; n < 100; n++) {
			clock += 1000;
			devices.observe(make(n));
		}
		expect(devices.list()).toHaveLength(100);
		clock += 1000;
		devices.observe(make(100));
		const ids = devices.list().map((d) => d.id);
		expect(ids).toHaveLength(100);
		expect(ids).toContain("nDevice0");
		expect(devices.aiEnabled("nDevice0")).toBe(false);
		expect(ids).not.toContain("nDevice1");
		expect(devices.aiEnabled("nDevice100")).toBe(true);
		// the one that made room is on again when it visits
		clock += 1000;
		devices.observe(make(1));
		expect(devices.aiEnabled("nDevice1")).toBe(true);
		// every device turned off: nothing more is recorded or allowed, and no device that is off is lost
		const full = new TailnetDevices(fresh());
		for (let n = 0; n < 100; n++) {
			full.observe(make(n));
			full.setAi(`nDevice${n}`, false);
		}
		full.observe(make(500));
		expect(full.list()).toHaveLength(100);
		expect(full.aiEnabled("nDevice0")).toBe(false);
		expect(full.aiEnabled("nDevice500")).toBe(false);
	});

	test("the header's login is read as Serve writes it, including a word encoded for non-ASCII", () => {
		expect(loginOfHeader("owner@example.com")).toBe("owner@example.com");
		expect(loginOfHeader(" owner@example.com ")).toBe("owner@example.com");
		expect(loginOfHeader("=?utf-8?q?=EC=95=88@example.com?=")).toBe(
			"안@example.com",
		);
		expect(loginOfHeader("=?UTF-8?Q?a_b@example.com?=")).toBe(
			"a b@example.com",
		);
		expect(
			loginOfHeader(
				`=?utf-8?b?${Buffer.from("안@example.com").toString("base64")}?=`,
			),
		).toBe("안@example.com");
		// not UTF-8 or not complete: nothing that could equal a login
		expect(loginOfHeader("=?utf-8?q?=FF=FE?=")).toBe("");
	});
});

// A daemon bound to every interface (`--host 0.0.0.0`) is reached from a LAN address. A client there can send the public
// Host and the identity header itself, which Serve would have stripped, so the header counts only on a loopback
// connection (tailnetRequest). This is the real socket peer, not a stub: the machine connects to its own LAN address.
const LAN_ADDRESS = Object.values(networkInterfaces())
	.flat()
	.find((i) => i?.family === "IPv4" && !i.internal)?.address;

describe("a connection that does not come from this computer's loopback", () => {
	test.skipIf(!LAN_ADDRESS)(
		"the identity header on a LAN connection is not a tailnet request, the same header on loopback is",
		async () => {
			const lan = mkdtempSync(join("/tmp", "fc-remote-lan."));
			const wide = new Daemon({
				dataDir: join(lan, "data"),
				socket: join(lan, "d.sock"),
				host: "0.0.0.0",
				publicUrl: ORIGIN,
				gitSha: "test",
				channelSync: { auto: false },
				tailnet: tailnetLookup,
			});
			wide.start();
			try {
				const ask = (address: string, path: string, init: RequestInit = {}) =>
					fetch(`http://${address}:${wide.port}${path}`, {
						...init,
						headers: {
							host: HOST,
							...(init.method ? { origin: ORIGIN } : {}),
							...TAILNET_HEADERS,
							...init.headers,
						},
					});
				const aiRequests = [
					["GET", "/api/agent/models"],
					["GET", "/api/projects/x/agent"],
					["POST", "/api/projects/x/agent/prompt"],
					["POST", "/api/projects/x/agent/approval"],
					["POST", "/api/projects/x/import?name=a.png"],
				] as const;
				for (const [method, path] of aiRequests) {
					const init: RequestInit =
						method === "GET" ? {} : { method, body: "{}" };
					const asked = tailnetLookup.asked.length;
					const outside = await ask(LAN_ADDRESS ?? "", path, init);
					// nothing was asked of Tailscale for a request that is not from this computer's loopback
					expect(tailnetLookup.asked.length).toBe(asked);
					expect({
						path,
						status: outside.status,
						code: await code(outside),
					}).toEqual({ path, status: 403, code: "remote_route_forbidden" });
					// the same request from this computer's loopback passes the remote list (the project is not there)
					const inside = await ask("127.0.0.1", path, init);
					expect({
						path,
						refused: (await code(inside)) === "remote_route_forbidden",
					}).toEqual({ path, refused: false });
				}
				// what the plain remote list takes does not depend on the header or the peer
				expect((await ask(LAN_ADDRESS ?? "", "/api/projects")).status).toBe(
					200,
				);
			} finally {
				await wide.stop();
				rmSync(lan, { recursive: true, force: true });
			}
		},
	);
});

describe("a video's place in the lists, from an allowed device (#2714)", () => {
	/** The devices as the block needs them, whatever the blocks before it left. */
	const allow = (device: TailnetDevice, on: boolean) => {
		daemon.tailnetDevices.observe(device);
		daemon.tailnetDevices.setAi(device.id, on);
	};
	const video = async (name: string): Promise<string> => {
		const res = await local(
			"/api/projects/open",
			json({ path: join(root, "projects", name), create: true, name }),
		);
		expect(res.status).toBe(200);
		return (await res.json()).project.id;
	};
	const listed = async (id: string) => {
		const { projects } = await (await tailnet("/api/projects")).json();
		return projects.find((p: { id: string }) => p.id === id);
	};
	beforeAll(() => {
		tailnetLookup.owners = OWNER;
		tailnetLookup.broken = false;
		allow(PHONE, true);
		allow(LAPTOP, false);
	});

	test("완료로 옮기기, back and the person's value dropped are what the Mac's list says too", async () => {
		const id = await video("list-done");
		const move = async (state: string) => {
			const res = await tailnet(`/api/projects/${id}/done`, json({ state }));
			expect(res.status).toBe(200);
			const { project } = await res.json();
			expect((await listed(id)).done).toEqual(project.done);
			return project.done;
		};
		expect((await listed(id)).done).toMatchObject({
			done: false,
			override: null,
		});
		expect(await move("done")).toMatchObject({ done: true, override: "done" });
		expect(await move("active")).toMatchObject({
			done: false,
			override: "active",
		});
		expect(await move("auto")).toMatchObject({ done: false, override: null });
		const wrong = await tailnet(
			`/api/projects/${id}/done`,
			json({ state: "gone" }),
		);
		expect(await code(wrong)).toBe("bad_params");
	});

	test("목록에서 빼기 leaves the files, waits for Pi, and the device cannot put the video back", async () => {
		const id = await video("list-close");
		const file = join(root, "projects", "list-close", "document.json");
		expect(statSync(file).isFile()).toBe(true);
		// the host is there once the daemon has been asked about Pi
		expect((await tailnet("/api/agent/activity")).status).toBe(200);
		const running = spyOn(PiAgentHost.prototype, "isRunning");
		try {
			running.mockImplementation((project: string) => project === id);
			const busy = await tailnet(`/api/projects/${id}/close`, json({}));
			expect(busy.status).toBe(409);
			expect(await code(busy)).toBe("pi_agent_busy");
			expect(await listed(id)).toBeDefined();
		} finally {
			running.mockRestore();
		}
		const closed = await tailnet(`/api/projects/${id}/close`, json({}));
		expect(await closed.json()).toMatchObject({ ok: true, closed: id });
		expect(await listed(id)).toBeUndefined();
		expect(statSync(file).isFile()).toBe(true);
		const back = await tailnet(
			"/api/projects/open",
			json({ path: join(root, "projects", "list-close") }),
		);
		expect(await code(back)).toBe("remote_route_forbidden");
	});

	test("nobody else may: no header, Funnel, another login, a device the Mac turned off", async () => {
		const id = await video("list-refused");
		const others: [Record<string, string>, string][] = [
			[{}, "remote_route_forbidden"],
			[
				{ ...TAILNET_HEADERS, "tailscale-funnel-request": "?1" },
				"remote_route_forbidden",
			],
			[
				{
					"tailscale-user-login": STRANGER.login,
					"x-forwarded-for": ADDRESS.stranger,
				},
				"tailnet_login_not_allowed",
			],
			[
				{ "tailscale-user-login": OWNER, "x-forwarded-for": ADDRESS.laptop },
				"tailnet_device_not_allowed",
			],
		];
		for (const [headers, refusal] of others)
			for (const [step, body] of [
				["done", { state: "done" }],
				["close", {}],
			] as const) {
				const init = json(body);
				const res = await remote(`/api/projects/${id}/${step}`, {
					...init,
					headers: { ...init.headers, ...headers },
				});
				expect({ step, status: res.status, code: await code(res) }).toEqual({
					step,
					status: 403,
					code: refusal,
				});
			}
		expect((await listed(id)).done.done).toBe(false);
	});
});
