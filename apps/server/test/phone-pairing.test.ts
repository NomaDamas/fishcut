import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	hashDocument,
	serializeDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import { phonePeer } from "../src/phone-network.ts";
import { PhonePairing } from "../src/phone-pairing.ts";
import { PiAgentHost } from "../src/pi-agent.ts";
import { ProjectAnalysisStore } from "../src/project-analysis.ts";
import { ProjectPosters, posterKey } from "../src/project-posters.ts";
import { ProjectRegistry } from "../src/projects.ts";
import { TAILNET_ROUTES } from "../src/remote-access.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	setSystemTime();
	while (cleanups.length) cleanups.pop()?.();
});

function setup(ai?: ConstructorParameters<typeof PhonePairing>[6]) {
	const root = mkdtempSync(join(tmpdir(), "fc-phone-"));
	const kinds = createDefaultKinds();
	const projects = new ProjectRegistry(
		new CommandRunner(kinds, createDefaultCommands()),
	);
	const dir = join(root, "project");
	mkdirSync(dir);
	const path = "Resources/Lut/current.cube";
	const source = "sample-without-extension";
	writeFileSync(join(dir, source), "sample");
	const doc = {
		...createDocument({ name: "phone test" }),
		assets: [
			createAsset(kinds, {
				id: "asset_img",
				kind: "image",
				source: { root: "project", path: source, sha256: "a".repeat(64) },
				props: { width: 4, height: 4 },
			}),
		],
		tracks: [
			createTrack({
				id: "trk",
				type: "visual",
				name: "v",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "first",
						kind: "image",
						asset_id: "asset_img",
						at_us: 0,
						duration_us: 1_000_000,
						props: { lut: path, lut_intensity: 1 },
					}),
				],
			}),
		],
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	const { project } = projects.open(dir);
	const other = projects.open(join(root, "second"), {
		create: true,
		name: "second",
	}).project;
	let identity = "synthetic-lan";
	const network = () =>
		identity ? { address: "127.0.0.1", identity } : undefined;
	const posters = new ProjectPosters(root);
	const open = () =>
		new PhonePairing(root, root, projects, posters, network, 25, ai);
	let service = open();
	cleanups.push(() => {
		service.stop();
		posters.stop();
		projects.closeAll();
		rmSync(root, { recursive: true, force: true });
	});
	const manageWorkspace = (method: string, device?: string, body?: object) =>
		service.manage(
			new Request(
				`http://localhost/api/phone-pairing${device ? `/workspace/devices/${device}` : ""}`,
				{ method, ...(body ? { body: JSON.stringify(body) } : {}) },
			),
		);
	const manage = (method: string, projectId = project.id, device?: string) =>
		service.manage(
			new Request(
				`http://localhost/api/phone-pairing/${projectId}${device ? `/${device}` : ""}`,
				{ method },
			),
		);
	const issue = async (id = project.id) => {
		const response = await manage("POST", id);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { url: string; expires_at: string };
		const url = new URL(body.url);
		return {
			id: decodeURIComponent(url.hash.split("/")[2] ?? ""),
			origin: url.origin,
			key: url.hash.split("/").at(-1),
			expiry: Date.parse(body.expires_at),
		};
	};
	return {
		root,
		posters,
		project,
		other,
		path,
		manage,
		manageWorkspace,
		issue,
		setNetwork: (value: string) => {
			identity = value;
		},
		restart: (afterStop?: () => void) => {
			service.stop();
			afterStop?.();
			service = open();
		},
	};
}
async function redeem(
	invite: { id: string; origin: string; key: string | undefined },
	cookie?: string,
) {
	return fetch(
		`${invite.origin}/api/projects/${encodeURIComponent(invite.id)}/phone-pairing/redeem`,
		{
			method: "POST",
			headers: {
				origin: invite.origin,
				"content-type": "application/json",
				...(cookie ? { cookie } : {}),
			},
			body: JSON.stringify({ key: invite.key, name: "Test phone" }),
		},
	);
}
function cookie(response: Response) {
	const text = response.headers.get("set-cookie");
	expect(text).toContain("HttpOnly");
	return text?.split(";")[0] ?? "";
}

test("the QR is single-use under concurrent redemption and expires after five minutes", async () => {
	const s = setup();
	const first = await s.issue(),
		second = await s.issue();
	expect(first.key).toMatch(/^[a-f0-9]{64}$/);
	expect((await redeem(first)).status).toBe(401);
	const attempts = await Promise.all([redeem(second), redeem(second)]);
	expect(attempts.map((r) => r.status).sort()).toEqual([200, 401]);
	const third = await s.issue();
	setSystemTime(new Date(third.expiry + 1));
	expect((await redeem(third)).status).toBe(401);
});

test("a grant stays on its project and network across restart; removing it closes the live stream", async () => {
	const s = setup(),
		invite = await s.issue();
	const value = cookie(await redeem(invite)),
		headers = { cookie: value };
	const url = `${invite.origin}/api/projects/${s.project.id}`;
	const grant = join(s.root, "phone-pairing.json");
	expect(statSync(grant).mode & 0o777).toBe(0o600);
	expect(readFileSync(grant, "utf8")).not.toContain(
		value.split("=")[1] ?? value,
	);
	s.restart();
	expect((await fetch(url, { headers })).status).toBe(200);
	expect(
		(await fetch(`${invite.origin}/api/projects/${s.other.id}`, { headers }))
			.status,
	).toBe(401);
	expect(
		(
			await fetch(url, {
				headers: { ...headers, origin: "https://foreign.invalid" },
			})
		).status,
	).toBe(403);
	expect(
		(await fetch(url, { headers: { ...headers, host: "foreign.invalid" } }))
			.status,
	).toBe(403);
	for (const endpoint of [
		"/api/projects",
		"/api/commands",
		`/api/phone-pairing/${s.project.id}`,
	])
		expect((await fetch(invite.origin + endpoint, { headers })).status).toBe(
			403,
		);
	expect((await fetch(`${url}/agent`, { headers })).status).toBe(403);
	const meta = (await (await s.manage("GET")).json()) as {
		devices: { id: string }[];
	};
	const device = meta.devices[0]?.id;
	expect(device).toBeDefined();
	s.setNetwork("another-lan");
	await s.issue(s.other.id);
	expect((await fetch(url, { headers })).status).toBe(401);
	expect(await (await s.manage("GET")).json()).toEqual({
		ok: true,
		pending_expires_at: null,
		devices: [{ id: device, name: "Test phone" }],
	});
	s.setNetwork("synthetic-lan");
	await s.issue();
	const stream = await fetch(`${url}/events`, { headers });
	const reader = stream.body?.getReader();
	expect(new TextDecoder().decode((await reader?.read())?.value)).toContain(
		"event: hello",
	);
	expect((await s.manage("DELETE", s.project.id, device)).status).toBe(200);
	expect(new TextDecoder().decode((await reader?.read())?.value)).toContain(
		"event: revoked",
	);
	expect((await reader?.read())?.done).toBe(true);
	expect((await fetch(url, { headers })).status).toBe(401);
});

test("project edits use the shared history, media supports ranges, and lookups require a current project reference", async () => {
	const s = setup(),
		invite = await s.issue();
	const value = cookie(await redeem(invite)),
		headers = { cookie: value, origin: invite.origin };
	const base = `${invite.origin}/api/projects/${s.project.id}`;
	const apply = (body: object) =>
		fetch(`${base}/apply`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
	const before = s.project.baseRevision;
	const split = await apply({
		commands: {
			type: "segment.split",
			params: { segment_id: "first", at_us: 500_000, new_id: "second" },
		},
	});
	expect(split.status).toBe(200);
	expect(s.project.doc.tracks[0]?.segments.length).toBe(2);
	const remove = { type: "segment.delete", params: { segment_id: "second" } };
	expect(
		(await apply({ commands: remove, base_revision: before })).status,
	).toBe(409);
	expect(
		(await apply({ commands: [remove, { type: "track.add", params: {} }] }))
			.status,
	).toBe(403);
	expect((await apply({ commands: remove, draft: {} })).status).toBe(403);
	expect(s.project.doc.tracks[0]?.segments.length).toBe(2);
	expect((await apply({ commands: remove })).status).toBe(200);
	expect(s.project.doc.tracks[0]?.segments.length).toBe(1);
	expect(
		(
			await apply({
				commands: {
					type: "segment.trim",
					params: { segment_id: "first", edge: "end", to_us: 300_000 },
				},
			})
		).status,
	).toBe(200);
	const media = await fetch(`${base}/media/asset_img`, {
		headers: { ...headers, range: "bytes=1-3" },
	});
	expect(media.status).toBe(206);
	expect(await media.text()).toBe("amp");
	const saved = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = s.root;
	try {
		mkdirSync(join(s.root, "Resources/Lut"), { recursive: true });
		writeFileSync(join(s.root, s.path), "this filter");
		writeFileSync(join(s.root, "Resources/Lut/unused.cube"), "unused");
		const lut = (path: string) =>
			fetch(`${base}/luts/file?path=${encodeURIComponent(path)}`, { headers });
		expect(await (await lut(s.path)).text()).toBe("this filter");
		expect((await lut("Resources/Lut/unused.cube")).status).toBe(404);
	} finally {
		if (saved === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
		else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = saved;
	}
});

test("versioned phone fonts remain limited to the paired project's used font", async () => {
	const s = setup(),
		invite = await s.issue();
	const grant = cookie(await redeem(invite));
	const result = s.project.apply({
		commands: [
			{ type: "track.add", params: { id: "caption-track", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "caption-track",
					id: "caption-segment",
					asset: {
						id: "caption",
						kind: "text",
						props: {
							text: "Caption",
							font_family: "Pretendard",
							font_weight: 600,
						},
					},
					at_us: 0,
					duration_us: 1_000_000,
				},
			},
		],
		actor: "human",
		label: "font fixture",
	});
	expect(result.ok).toBe(true);
	const withGrant = (path: string) =>
		fetch(invite.origin + path, {
			headers: { cookie: grant, origin: invite.origin },
		});
	const body = await (
		await withGrant(`/api/projects/${s.project.id}/text-layout`)
	).json();
	const url = new URL(body.fonts[0].url, invite.origin);
	expect(url.searchParams.get("v")).toMatch(/^[a-f0-9]{64}$/);
	expect((await withGrant(url.pathname + url.search)).status).toBe(200);
	expect((await withGrant(url.pathname)).status).toBe(200);
	expect((await withGrant(`${url.pathname}?v=stale`)).status).toBe(404);
	expect(
		(await withGrant(url.pathname.replace("/600", "/400") + url.search)).ok,
	).toBe(false);
	expect(
		(
			await withGrant(
				url.pathname.replace(s.project.id, s.other.id) + url.search,
			)
		).ok,
	).toBe(false);
	expect((await fetch(url)).ok).toBe(false);
});

test("only peers on the bound private subnet may use the LAN listener", () => {
	const network = {
		address: "172.20.10.2",
		identity: "test",
		netmask: "255.255.255.240",
	};
	expect(phonePeer("172.20.10.6", network)).toBe(true);
	for (const ip of ["172.20.10.16", "10.0.0.1", "127.0.0.1", "203.0.113.1"])
		expect(phonePeer(ip, network)).toBe(false);
});

test("the Unix socket and authenticated loopback window can manage phones in remote mode", async () => {
	const root = mkdtempSync(join("/tmp", "fc-phone-host-"));
	const remote = new URL("https://private.example.invalid");
	const daemon = Daemon.launch({
		dataDir: root,
		socket: join(root, "d.sock"),
		gitSha: "test",
		sourceStamp: "test",
		publicUrl: remote.href,
		phoneNetwork: () => ({ address: "127.0.0.1", identity: "test" }),
	});
	try {
		const { project } = daemon.projects.open(join(root, "project"), {
			create: true,
			name: "host",
		});
		const launch = await fetch(daemon.launchUrl, { redirect: "manual" });
		const session = cookie(launch);
		for (const endpoint of [
			"/api/phone-pairing",
			`/api/phone-pairing/${project.id}`,
		]) {
			const host = `${daemon.url}${endpoint}`;
			const unix = await fetch(`http://localhost${endpoint}`, {
				unix: daemon.socketPath,
			});
			expect(unix.status).toBe(200);
			expect((await fetch(host)).status).toBe(401);
			expect((await fetch(host, { headers: { cookie: session } })).status).toBe(
				200,
			);
			expect(
				(
					await fetch(host, {
						headers: { host: remote.host, origin: remote.origin },
					})
				).status,
			).toBe(403);
			expect(
				(
					await fetch(host, {
						headers: { cookie: session, "x-forwarded-for": "127.0.0.1" },
					})
				).status,
			).toBe(403);
		}
	} finally {
		await daemon.stop();
		rmSync(root, { recursive: true, force: true });
	}
});

test("only a new invitation replaces an occupied saved port and preserves device registrations", async () => {
	const s = setup();
	const initial = await s.issue();
	const firstPort = Number(new URL(initial.origin).port);
	expect((await redeem(initial)).status).toBe(200);
	const list = async () =>
		(await (await s.manage("GET")).json()) as { devices: { id: string }[] };
	const before = await list();
	let occupant: Bun.Server<undefined> | undefined;
	try {
		s.restart(() => {
			occupant = Bun.serve({
				hostname: "127.0.0.1",
				port: firstPort,
				fetch: () => new Response("occupied"),
			});
		});
		const saved = () =>
			JSON.parse(readFileSync(join(s.root, "phone-pairing.json"), "utf8")) as {
				port: number;
			};
		expect(saved().port).toBe(firstPort);
		expect((await list()).devices).toEqual(before.devices);
		const next = await s.issue();
		expect(next.origin).not.toBe(initial.origin);
		expect(saved().port).toBe(Number(new URL(next.origin).port));
		expect((await list()).devices).toEqual(before.devices);
		expect((await redeem(next)).status).toBe(200);
	} finally {
		await occupant?.stop(true);
	}
});

test("a browser renews its existing row on this project, while other browsers keep their grants", async () => {
	const s = setup();
	const initial = await s.issue();
	const first = cookie(await redeem(initial));
	const second = cookie(await redeem(await s.issue()));
	const before = (await (await s.manage("GET")).json()).devices as {
		id: string;
	}[];
	const next = await s.issue();
	expect((await redeem({ ...next, id: s.other.id }, first)).status).toBe(401);
	const renewed = cookie(await redeem(next, first));
	expect(renewed).not.toBe(first);
	const after = (await (await s.manage("GET")).json()).devices as {
		id: string;
	}[];
	expect(after.map((d) => d.id).sort()).toEqual(before.map((d) => d.id).sort());
	const read = (token: string) =>
		fetch(`${initial.origin}/api/projects/${s.project.id}`, {
			headers: { cookie: token },
		});
	expect((await read(first)).status).toBe(401);
	expect((await read(second)).status).toBe(200);
	expect((await read(renewed)).status).toBe(200);
});

test("a remembered bookmark resumes after Wi-Fi loss or starting the daemon before the network", async () => {
	const s = setup(),
		invite = await s.issue(),
		token = cookie(await redeem(invite));
	const url = `${invite.origin}/api/projects/${s.project.id}`;
	async function waitFor(online: boolean) {
		for (let i = 0; i < 100; i++) {
			const status = await fetch(url, {
				headers: { cookie: token },
				signal: AbortSignal.timeout(250),
			}).then(
				(r) => r.status,
				() => 0,
			);
			if (status === (online ? 200 : 0)) return;
			await Bun.sleep(15);
		}
		throw new Error(
			`the bookmarked project did not become ${online ? "available" : "unreachable"}`,
		);
	}
	s.setNetwork("");
	await waitFor(false);
	s.setNetwork("synthetic-lan");
	await waitFor(true);
	s.setNetwork("");
	s.restart();
	await waitFor(false);
	s.setNetwork("synthetic-lan");
	await waitFor(true);
});

test("a workspace QR lists open projects, edits through the phone API, and can be revoked independently of a project grant", async () => {
	const s = setup();
	writeFileSync(join(s.root, "index.html"), "phone shell");
	const scopedInvite = await s.issue();
	const created = await s.manageWorkspace("POST");
	expect(created.status).toBe(200);
	const url = new URL((await created.json()).url);
	expect(url.pathname).toBe("/mobile/");
	expect(url.hash).toMatch(/^#\/pair\/[a-f0-9]{64}$/);
	expect(await (await fetch(url)).text()).toBe("phone shell");
	const key = url.hash.slice("#/pair/".length);
	const claim = (key: string | undefined, prior?: string) =>
		fetch(`${url.origin}/api/phone-pairing/redeem`, {
			method: "POST",
			headers: { origin: url.origin, ...(prior ? { cookie: prior } : {}) },
			body: JSON.stringify({ key, name: "Workspace phone" }),
		});
	expect((await claim(scopedInvite.key)).status).toBe(401);
	expect((await redeem({ ...scopedInvite, key })).status).toBe(401);
	const projectCookie = cookie(await redeem(scopedInvite));
	const issued = await claim(key);
	expect(await issued.json()).toEqual({ ok: true });
	expect(issued.headers.get("set-cookie")).toContain("Path=/api;");
	const workCookie = cookie(issued);
	expect(workCookie.split("=")[0]).not.toBe(projectCookie.split("=")[0]);
	expect((await claim(key)).status).toBe(401);
	const read = (path: string, auth = workCookie) =>
		fetch(url.origin + path, { headers: { cookie: auth } });
	expect((await read("/api/projects", projectCookie)).status).toBe(403);
	expect(
		(await read(`/api/projects/${s.other.id}`, projectCookie)).status,
	).toBe(401);
	// A previously paired workspace device did not record an AI permission.
	s.restart(() => {
		const path = join(s.root, "phone-pairing.json");
		const legacy = JSON.parse(readFileSync(path, "utf8"));
		for (const device of legacy.devices) delete device.ai_enabled;
		writeFileSync(path, JSON.stringify(legacy));
	});
	expect((await (await read("/api/projects")).json()).ai_enabled).toBe(false);
	const posterFolder = join(s.posters.dir, posterKey(s.project.dir));
	mkdirSync(posterFolder, { recursive: true });
	const hash = hashDocument(s.project.history.committedDoc);
	writeFileSync(
		join(posterFolder, `${hash}.jpg`),
		Buffer.from([255, 216, 255, 217]),
	);
	// opened in the app on the Mac (#2656): the phone home orders by it, and a project without it has no such key
	s.other.markAppOpened();
	const list = (await (await read("/api/projects")).json()) as {
		projects: { id: string; name: string; poster_url?: string }[];
	};
	expect(list.projects.map((p) => p.id).sort()).toEqual(
		[s.project.id, s.other.id].sort(),
	);
	for (const p of list.projects) {
		expect(Object.keys(p).sort()).toEqual(
			[
				"id",
				"name",
				"opened_at",
				"base_revision",
				"revision",
				"frame",
				"style",
				"title",
				...(p.id === s.project.id ? ["poster_url"] : ["app_opened_at"]),
			].sort(),
		);
		expect((await read(`/api/projects/${p.id}`)).status).toBe(200);
	}
	const poster = list.projects.find((p) => p.id === s.project.id)?.poster_url;
	if (!poster) throw new Error("missing cached poster URL");
	const thumb = await read(poster);
	expect(thumb.status).toBe(200);
	expect(thumb.headers.get("content-type")).toBe("image/jpeg");
	expect(new Uint8Array(await thumb.arrayBuffer())).toEqual(
		new Uint8Array([255, 216, 255, 217]),
	);
	expect((await fetch(url.origin + poster)).status).toBe(401);
	expect((await read(poster, projectCookie)).status).toBe(403);
	expect((await read(`${poster}?path=example`)).status).toBe(404);
	expect(s.posters.jobs()).toHaveLength(0);
	const post = (path: string, body: object) =>
		fetch(url.origin + path, {
			method: "POST",
			headers: { cookie: workCookie, origin: url.origin },
			body: JSON.stringify(body),
		});
	expect(
		(
			await post(`/api/projects/${s.project.id}/apply`, {
				commands: {
					type: "segment.trim",
					params: { segment_id: "first", edge: "end", to_us: 500_000 },
				},
			})
		).status,
	).toBe(200);
	for (const path of [
		"/api/phone-pairing",
		"/api/commands",
		"/health",
		"/api/launch-url",
		"/api/agent/conversations",
		"/api/agent/providers",
		"/api/agent/sign-in",
		`/api/projects/${s.other.id}/agent/conversations`,
		`/api/projects/${s.other.id}/agent`,
	])
		expect((await read(path)).status).toBe(403);
	// a phone neither starts nor cancels a model sign-in (#2590)
	for (const method of ["POST", "DELETE"]) {
		const refused = await fetch(`${url.origin}/api/agent/sign-in`, {
			method,
			headers: { cookie: workCookie, origin: url.origin },
			body: JSON.stringify({ provider: "openai" }),
		});
		expect(refused.status).toBe(403);
		expect((await refused.json()).error.code).toBe("phone_route_forbidden");
	}
	expect((await post(`/api/projects/${s.other.id}/jobs`, {})).status).toBe(403);
	const devices = (await (await s.manageWorkspace("GET")).json()).devices as {
		id: string;
		name: string;
	}[];
	expect(devices.map((d) => d.name)).toEqual(["Workspace phone"]);
	const scopedDevices = (await (await s.manage("GET")).json()).devices as {
		id: string;
		name: string;
	}[];
	expect(scopedDevices.map((d) => d.name)).toEqual(["Test phone"]);
	expect((await s.manageWorkspace("DELETE", scopedDevices[0]?.id)).status).toBe(
		404,
	);
	expect(
		(await s.manageWorkspace("PUT", devices[0]?.id, { ai_enabled: true }))
			.status,
	).toBe(200);
	s.restart();
	expect((await (await read("/api/projects")).json()).ai_enabled).toBe(true);
	const streams = await Promise.all(
		[s.project, s.other].map(async (p) => {
			const res = await read(`/api/projects/${p.id}/events`);
			if (!res.body) throw new Error("missing events");
			const reader = res.body.getReader();
			expect(new TextDecoder().decode((await reader.read()).value)).toContain(
				"event: hello",
			);
			return reader;
		}),
	);
	expect((await s.manageWorkspace("DELETE", devices[0]?.id)).status).toBe(200);
	for (const reader of streams) {
		expect(new TextDecoder().decode((await reader.read()).value)).toContain(
			"event: revoked",
		);
		expect((await reader.read()).done).toBe(true);
	}
	expect((await read("/api/projects")).status).toBe(401);
	expect((await read(`/api/projects/${s.other.id}`)).status).toBe(401);
	expect(
		(await read(`/api/projects/${s.project.id}`, projectCookie)).status,
	).toBe(200);
});

test("only a locally enabled workspace device can use project AI and register verified visual bytes", async () => {
	const root = mkdtempSync(join("/tmp", "fc-phone-ai-"));
	const daemon = Daemon.launch({
		dataDir: root,
		socket: join(root, "d.sock"),
		phoneNetwork: () => ({ address: "127.0.0.1", identity: "test" }),
	});
	const manage = (method: string, path = "", body?: object) =>
		fetch(`http://localhost/api/phone-pairing${path}`, {
			unix: daemon.socketPath,
			method,
			...(body ? { body: JSON.stringify(body) } : {}),
		});
	try {
		const { project } = daemon.projects.open(join(root, "video"), {
			create: true,
			name: "video",
		});
		const pair = async (path = "", previous?: string) => {
			const link = new URL((await (await manage("POST", path)).json()).url);
			const scoped = path !== "";
			const response = await fetch(
				link.origin +
					(scoped
						? `/api/projects/${project.id}/phone-pairing/redeem`
						: "/api/phone-pairing/redeem"),
				{
					method: "POST",
					headers: {
						origin: link.origin,
						...(previous ? { cookie: previous } : {}),
					},
					body: JSON.stringify({ key: link.hash.split("/").at(-1) }),
				},
			);
			expect(response.status).toBe(200);
			return { origin: link.origin, cookie: cookie(response) };
		};
		const workspace = await pair();
		const other = await pair();
		const scoped = await pair(`/${project.id}`);
		const base = `/api/projects/${project.id}`;
		const read = (path: string, cookie = workspace.cookie) =>
			fetch(workspace.origin + path, { headers: { cookie } });
		const devices = async () => (await (await manage("GET")).json()).devices;
		const device = (await devices())[0];
		// a new workspace phone starts with the AI 작업실 on (#2249)
		expect(device.ai_enabled).toBe(true);
		expect((await read(`${base}/agent/conversations`)).status).toBe(200);
		const grantPath = `/workspace/devices/${device.id}`;
		const change = (enabled: boolean) =>
			manage("PUT", grantPath, { ai_enabled: enabled });
		// each phone has its own switch: both are off, and only the first is turned on again below
		const second = (await devices()).find(
			(d: { id: string }) => d.id !== device.id,
		);
		for (const id of [device.id, second.id])
			expect(
				(await manage("PUT", `/workspace/devices/${id}`, { ai_enabled: false }))
					.status,
			).toBe(200);
		expect((await read(`${base}/agent/conversations`)).status).toBe(403);
		expect(
			(
				await fetch(`${workspace.origin}/api/phone-pairing${grantPath}`, {
					method: "PUT",
					headers: { origin: workspace.origin, cookie: workspace.cookie },
					body: '{"ai_enabled":true}',
				})
			).status,
		).toBe(403);
		expect((await change(true)).status).toBe(200);
		for (const unauthorized of [other.cookie, scoped.cookie, "invalid"]) {
			expect((await read(`${base}/agent/conversations`, unauthorized)).ok).toBe(
				false,
			);
			expect((await read("/api/agent/models", unauthorized)).ok).toBe(false);
		}
		expect((await (await read("/api/projects")).json()).ai_enabled).toBe(true);
		// a phone cannot set the permission mode, so it is not told one (#2572)
		const catalog = await read("/api/agent/models");
		expect(catalog.status).toBe(200);
		expect(await catalog.json()).not.toHaveProperty("default_permission_mode");
		expect((await read(`${base}/agent/conversations`)).status).toBe(200);
		expect((await read(`${base}/agent?path=/etc/passwd`)).status).toBe(400);
		for (const path of [
			"/api/agent/conversations",
			`${base}/jobs`,
			"/api/publishing",
			"/api/publishing/captions?post=instagram%3Av1",
			"/api/agent/models/default",
		])
			expect((await read(path)).ok).toBe(false);
		// what its Pi may run: no new project, a language version among them (#2614), and nothing of this Mac's 3D stage
		let tools: readonly ToolDefinition[] = [];
		const asked = spyOn(PiAgentHost.prototype, "prompt").mockImplementation(((
			_id: string,
			_input: unknown,
			given: readonly ToolDefinition[],
		) => {
			tools = given;
			return Promise.resolve({ models: [], messages: [], running: true });
		}) as never);
		const sent = await fetch(`${workspace.origin + base}/agent/prompt`, {
			method: "POST",
			headers: { cookie: workspace.cookie, origin: workspace.origin },
			body: JSON.stringify({ text: "영어판으로 만들어 줘" }),
		}).finally(() => asked.mockRestore());
		expect(sent.status).toBe(200);
		const cli = tools.find((t) => t.name === "fishcut_cli");
		const cliAnswer = async (argv: string[]) =>
			(
				await cli?.execute(
					"probe",
					{ argv },
					undefined,
					undefined,
					{} as ExtensionToolContext,
				)
			)?.details;
		const help = JSON.stringify(await cliAnswer(["help"]));
		expect(help).toContain("apply");
		for (const missing of ["create --lang", "visual3d."])
			expect(help).not.toContain(missing);
		expect(await cliAnswer(["create", "--lang", "en"])).toMatchObject({
			ok: false,
			code: "new_project_not_available_here",
		});
		expect(daemon.projects.list()).toHaveLength(1);
		const upload = (name: string, bytes: BodyInit, cookie = workspace.cookie) =>
			fetch(
				`${workspace.origin + base}/import?name=${encodeURIComponent(name)}`,
				{
					method: "POST",
					headers: {
						cookie,
						origin: workspace.origin,
						"content-type": "application/octet-stream",
					},
					body: bytes,
				},
			);
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
			"base64",
		);
		expect((await upload("../outside.png", png)).status).toBe(400);
		expect((await upload("sound.wav", png)).status).toBe(415);
		for (const name of [
			"desktop.bmp",
			"desktop.tif",
			"desktop.tiff",
			"desktop.heic",
		])
			expect((await upload(name, png)).status).toBe(415);
		const tiff = Bun.spawnSync([
			FFMPEG,
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=16x16",
			"-frames:v",
			"1",
			"-c:v",
			"tiff",
			"-f",
			"image2pipe",
			"pipe:1",
		]);
		expect(tiff.exitCode).toBe(0);
		expect(
			(await upload("photo.png", Uint8Array.from(tiff.stdout))).status,
		).toBe(415);
		expect((await upload("image.png", png, other.cookie)).status).toBe(403);
		expect((await upload("playlist.png", "#EXTM3U")).status).toBe(415);
		const added = await upload("image.png", png);
		const answer = await added.json();
		expect(added.status, JSON.stringify(answer)).toBe(200);
		expect(
			project.doc.assets.some(
				(a) => a.id === answer.asset_id && a.kind === "image",
			),
		).toBe(true);
		const clip = Bun.file(
			join(
				import.meta.dir,
				"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
			),
		);
		const video = await upload("clip.mp4", clip);
		const imported = await video.json();
		expect(video.status, JSON.stringify(imported)).toBe(200);
		expect(
			project.doc.assets.some(
				(a) => a.id === imported.asset_id && a.kind === "video",
			),
		).toBe(true);
		const renewed = await pair("", workspace.cookie);
		expect(
			(await devices()).find((d: { id: string }) => d.id === device.id)
				.ai_enabled,
		).toBe(true);
		expect((await read(`${base}/agent/conversations`)).ok).toBe(false);
		expect(
			(await read(`${base}/agent/conversations`, renewed.cookie)).status,
		).toBe(200);
		const events = await read(`${base}/events`, renewed.cookie);
		const reader = events.body?.getReader();
		if (!reader) throw new Error("missing project event stream");
		await reader.read();
		expect((await change(false)).status).toBe(200);
		expect(new TextDecoder().decode((await reader.read()).value)).toContain(
			"event: phone_permissions",
		);
		await reader.cancel();
		expect(
			(await read(`${base}/agent/conversations`, renewed.cookie)).status,
		).toBe(403);
		expect((await (await read(base, renewed.cookie)).json()).ai_enabled).toBe(
			false,
		);
		// a phone the person turned off stays off when it is connected again
		const again = await pair("", renewed.cookie);
		expect((await (await read(base, again.cookie)).json()).ai_enabled).toBe(
			false,
		);
	} finally {
		await daemon.stop();
		rmSync(root, { recursive: true, force: true });
	}
}, 20000);

test("a saved address that does not open again is told once with its cause, and so is a damaged file", async () => {
	const s = setup();
	const invite = await s.issue();
	cookie(await redeem(invite));
	const warn = spyOn(console, "warn").mockImplementation(() => {});
	let taken: ReturnType<typeof Bun.serve> | undefined;
	try {
		s.restart(() => {
			taken = Bun.serve({
				hostname: "127.0.0.1",
				port: Number(new URL(invite.origin).port),
				fetch: () => new Response(),
			});
		});
		await Bun.sleep(200);
		expect(warn.mock.calls).toEqual([
			[
				"phone pairing could not reopen the saved address",
				expect.stringContaining("(EADDRINUSE)"),
			],
		]);
		warn.mockClear();
		s.restart(() =>
			writeFileSync(join(s.root, "phone-pairing.json"), '{"schema":'),
		);
		expect(warn.mock.calls).toHaveLength(1);
		expect(String(warn.mock.calls[0]?.[1])).toContain("JSON");
	} finally {
		taken?.stop(true);
		warn.mockRestore();
	}
});

// #2541: the phone list carries the 분석 프로젝트 marker, so the phone hides those projects too, and no sources; the
// phone port makes no project
test("the phone list marks an analysis project and the phone cannot make one", async () => {
	const data = mkdtempSync(join(tmpdir(), "fc-phone-analysis-"));
	cleanups.push(() => rmSync(data, { recursive: true, force: true }));
	const store = new ProjectAnalysisStore(data);
	const s = setup({ analysis: store } as never);
	const url = "https://www.youtube.com/shorts/AAAAAAAAAAA";
	store.set({
		id: s.other.id,
		path: s.other.dir,
		url,
		video_id: "youtube:AAAAAAAAAAA",
		skill: null,
	});
	writeFileSync(join(s.root, "index.html"), "phone shell");
	const created = await s.manageWorkspace("POST");
	const link = new URL((await created.json()).url);
	const issued = await fetch(`${link.origin}/api/phone-pairing/redeem`, {
		method: "POST",
		headers: { origin: link.origin },
		body: JSON.stringify({ key: link.hash.slice("#/pair/".length) }),
	});
	const headers = { cookie: cookie(issued), origin: link.origin };
	const list = (await (
		await fetch(`${link.origin}/api/projects`, { headers })
	).json()) as { projects: { id: string; analysis?: object }[] };
	const rows = new Map(list.projects.map((p) => [p.id, p]));
	expect(rows.get(s.other.id)?.analysis).toEqual({
		url,
		video_id: "youtube:AAAAAAAAAAA",
		reference_id: null,
		skill: null,
	});
	expect(rows.get(s.project.id)).not.toHaveProperty("analysis");
	expect(rows.get(s.other.id)).not.toHaveProperty("sources");
	const made = await fetch(`${link.origin}/api/projects`, {
		method: "POST",
		headers,
		body: JSON.stringify({ analysis: { url } }),
	});
	expect(made.status).toBe(403);
	// nor a 새 판 by a post (#2725): the phone's server has no such route and never passes it on
	const edition = await fetch(`${link.origin}/api/projects/edition`, {
		method: "POST",
		headers,
		body: JSON.stringify({ post: "instagram:a" }),
	});
	expect(edition.ok).toBe(false);
	expect(await edition.text()).toContain("project_not_open");
});

// #2614: a device at the Tailscale address is given one feature after another, and none of it reaches this port by itself
test("a QR phone with the AI 작업실 on is refused what only a tailnet device may ask", async () => {
	const s = setup({ analysis: { snapshot: () => undefined } } as never);
	writeFileSync(join(s.root, "index.html"), "phone shell");
	const link = new URL((await (await s.manageWorkspace("POST")).json()).url);
	const issued = await fetch(`${link.origin}/api/phone-pairing/redeem`, {
		method: "POST",
		headers: { origin: link.origin },
		body: JSON.stringify({ key: link.hash.slice("#/pair/".length) }),
	});
	const headers = { cookie: cookie(issued), origin: link.origin };
	const list = async () =>
		(await fetch(`${link.origin}/api/projects`, { headers })).json();
	expect((await list()).ai_enabled).toBe(true);
	// what this port has too: the models, a video's conversation, and the picture or video it attaches
	const here =
		/^(GET \/api\/agent\/models|\w+ \/api\/projects\/:id\/(agent(\/.*)?|import))$/;
	const rows = TAILNET_ROUTES.filter(
		(r) => !here.test(`${r.method} ${r.path}`),
	);
	expect(rows.map((r) => r.path)).toContain("/api/projects/:id/close");
	for (const { method, path } of rows) {
		const answer = await fetch(
			link.origin + path.replaceAll(":id", s.other.id),
			{ method, headers, ...(method === "GET" ? {} : { body: "{}" }) },
		);
		const { error } = await answer.json();
		expect({ method, path, status: answer.status, code: error?.code }).toEqual({
			method,
			path,
			status: 403,
			code: "phone_route_forbidden",
		});
	}
	const { projects } = await list();
	expect(projects.map((p: { id: string }) => p.id)).toContain(s.other.id);
});
