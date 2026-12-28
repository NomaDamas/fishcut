// 레퍼런스 찾기 on an allowed phone (#2717): what a tailnet device may write there, and the two general routes it reaches
// for 가져가 분석 (a new project by its name, the download of one public video). Without the proof of the device every one
// of them is refused, and with it nothing else of those routes opens.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DiscoveryRegistry, importedCandidate } from "@fishcut/core/discovery";
import { Daemon } from "../src/daemon.ts";
import type { Job } from "../src/jobs.ts";
import { TAILNET_ROUTES } from "../src/remote-access.ts";
import {
	fakePictureServer,
	fakeYtDlp,
	PNG,
	until,
} from "./thumbnail-stand-ins.ts";
import { turnedOffMidway } from "./turned-off-midway.ts";

const CLIP = resolve(
	import.meta.dir,
	"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
);
const DOWNLOADER = resolve(
	import.meta.dir,
	"../../../packages/core/providers/test/fake-download.ts",
);
const ORIGIN = "https://fishcut.example.ts.net";
// Synthetic values only: no real login, device, account or video appears in this repository.
const OWNER = "owner@example.com";
const DEVICE = { id: "nPhoneTest1CNTRL", name: "test-phone", login: OWNER };
const VIDEO = "https://www.youtube.com/shorts/abcdefghijk";
/** A made-up name and password: a link that carries one is refused. */
const LOGIN = "user:pass";
/** The fake downloader holds a link with "slow" in it, so a test sees the job while it runs. */
const SLOW = "https://www.youtube.com/shorts/fillerslow0";
const CANDIDATE = "youtube:abcdefghijk";
const TIKTOK =
	"https://www.tiktok.com/@fixture_account/video/7000000000000000001";
const PICTURE =
	"https://p16-common-sign.tiktokcdn.com/obj/fixture.jpg?x-sig=one";

const root = realpathSync(mkdtempSync("/tmp/fc-device."));
const projectsRoot = join(root, "projects");
const saved: Record<string, string | undefined> = {};
const tool = fakeYtDlp(join(root, "bin"));
const pictures = fakePictureServer({ [PICTURE]: { body: PNG } });
let daemon: Daemon;
/** Ends the search that is running (the stand-in never answers by itself). */
let searching: { query: string; signal: AbortSignal } | undefined;

/** A request as Tailscale Serve hands it over for the phone; `proof: false` is the same page without the login. */
function ask(path: string, body?: unknown, proof = true) {
	return fetch(`${daemon.url}${path}`, {
		...(body === undefined
			? {}
			: {
					method: "POST",
					body: body instanceof ReadableStream ? body : JSON.stringify(body),
				}),
		headers: {
			host: new URL(ORIGIN).host,
			...(body === undefined
				? {}
				: { origin: ORIGIN, "content-type": "application/json" }),
			...(proof
				? {
						"tailscale-user-login": OWNER,
						"x-forwarded-for": "100.64.0.11",
					}
				: {}),
		},
	});
}
const answer = async (res: Response) => ({
	status: res.status,
	body: (await res.json()) as {
		error?: { code: string; message: string };
		candidate?: { id: string; saved: boolean; user_notes: string };
		candidates?: { id: string }[];
		search?: { id: string; status: string };
		account?: { id: string };
		accounts?: { id: string }[];
		project?: { id: string; name: string; path: string };
		job?: Job;
		note_id?: string;
		items?: { id: string; state: string; picture?: string }[];
	},
});
const post = async (path: string, body: unknown = {}, proof = true) =>
	answer(await ask(path, body, proof));
const refusal = ({ status, body }: Awaited<ReturnType<typeof post>>) => ({
	status,
	code: body.error?.code,
});
const FORBIDDEN = { status: 403, code: "remote_route_forbidden" };

beforeAll(() => {
	for (const [name, value] of [
		["FISHCUT_KEY_STORE", "memory"],
		["FISHCUT_API_FAKE_ONLY", "1"],
		["FISHCUT_PROVIDER_MODULES", DOWNLOADER],
		["FISHCUT_FAKE_DOWNLOAD_FILE", CLIP],
	] as const) {
		saved[name] = process.env[name];
		process.env[name] = value;
	}
	mkdirSync(projectsRoot, { recursive: true });
	const web = join(root, "web");
	mkdirSync(web);
	writeFileSync(join(web, "index.html"), "<!doctype html>");
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: web,
		publicUrl: ORIGIN,
		projectsRoot,
		gitSha: "test",
		channelSync: { auto: false },
		tailnet: { owner: async () => OWNER, whois: async () => DEVICE },
		thumbnailFetch: { program: tool.program, fetch: pictures.fetch, gapMs: 0 },
		discoveryRegistry: new DiscoveryRegistry().register({
			id: "fixture",
			name: "fixture",
			platforms: ["youtube"],
			available: () => true,
			limitation: "fixture",
			search: (request, signal) => {
				if (request.query !== "기다리는 검색")
					return Promise.resolve([importedCandidate(VIDEO)]);
				searching = { query: request.query, signal };
				return new Promise((_, reject) =>
					signal.addEventListener("abort", () => reject(signal.reason)),
				);
			},
		}),
	});
	daemon.start();
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
	for (const [name, value] of Object.entries(saved))
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
});

/** The daemon's own view of a job, until it ends. */
const ended = (id: string) => daemon.jobs.wait(id, 20_000);

describe("레퍼런스 찾기 from an allowed device", () => {
	test("a search runs and is stopped, and a page without the proof starts none", async () => {
		const body = { query: "기다리는 검색", platform: "youtube", limit: 12 };
		expect(refusal(await post("/api/discover/search", body, false))).toEqual(
			FORBIDDEN,
		);
		expect(searching).toBeUndefined();
		const started = await post("/api/discover/search", body);
		expect(started.status).toBe(200);
		const id = started.body.search?.id ?? "";
		expect(searching?.query).toBe("기다리는 검색");
		const stop = `/api/discover/searches/${id}/cancel`;
		expect(refusal(await post(stop, {}, false))).toEqual(FORBIDDEN);
		expect(searching?.signal.aborted).toBe(false);
		expect((await post(stop)).body.search?.status).toBe("canceled");
		expect(searching?.signal.aborted).toBe(true);
	});

	test("a link, its place in the saved ones and its memo", async () => {
		const added = await post("/api/discover/import", { url: VIDEO });
		expect(added.body.candidate?.id).toBe(CANDIDATE);
		const at = (action: string) =>
			`/api/discover/candidates/${encodeURIComponent(CANDIDATE)}/${action}`;
		for (const [action, body] of [
			["save", { user_notes: "첫 컷이 빠르다" }],
			["unsave", {}],
		] as const) {
			expect({
				action,
				...refusal(await post(at(action), body, false)),
			}).toEqual({ action, ...FORBIDDEN });
			const done = await post(at(action), body);
			expect({ action, status: done.status }).toEqual({ action, status: 200 });
			expect(done.body.candidate?.saved).toBe(action !== "unsave");
		}
		expect(daemon.referenceDiscovery.candidate(CANDIDATE).user_notes).toBe(
			"첫 컷이 빠르다",
		);
	});

	test("an account is followed, read and let go", async () => {
		const url = "https://www.tiktok.com/@fixture_account";
		expect(
			refusal(await post("/api/discover/accounts", { url }, false)),
		).toEqual(FORBIDDEN);
		const id =
			(await post("/api/discover/accounts", { url })).body.account?.id ?? "";
		expect(id).toBe("tiktok:fixture_account");
		for (const action of ["refresh", "unfollow"]) {
			const path = `/api/discover/accounts/${encodeURIComponent(id)}/${action}`;
			expect(refusal(await post(path, {}, false))).toEqual(FORBIDDEN);
			expect((await post(path)).status).toBe(200);
		}
		expect(daemon.referenceDiscovery.follow.list()).toEqual([]);
	});

	test("the pictures of its cards (#2936): asked for by their ids alone, and read at the address the answer gives", async () => {
		const path = "/api/discover/thumbnails";
		const cover = join(root, "cover.png");
		writeFileSync(cover, PNG);
		const service = daemon.referenceDiscovery;
		const held = service.import({
			url: "https://www.instagram.com/reel/FixtureCard1/",
			thumbnail: cover,
		}).id;
		const bare = service.import({ url: TIKTOK }).id;
		tool.always({ out: PICTURE });
		const at = (id: string) =>
			`/api/discover/candidates/${encodeURIComponent(id)}/thumbnail`;

		// without the proof of the device neither is answered, and nothing is fetched for it
		expect(refusal(await post(path, { ids: [bare] }, false))).toEqual(
			FORBIDDEN,
		);
		expect(
			refusal(await answer(await ask(at(held), undefined, false))),
		).toEqual(FORBIDDEN);
		// a device names cards and nothing else: it does not hold the answer open, and gives no address to read
		for (const more of [{ wait: true }, { wait: false }, { url: PICTURE }])
			expect({
				more,
				...refusal(await post(path, { ids: [bare], ...more })),
			}).toEqual({ more, ...FORBIDDEN });
		expect(refusal(await post(path))).toEqual({
			status: 400,
			code: "bad_params",
		});
		expect(service.thumbnailStatus().pending).toBe(0);

		// one the daemon holds is there at once, and one it has to fetch a little later
		const asked = await post(path, { ids: [held, bare, "tiktok:gone"] });
		expect(asked.body.items).toEqual([
			{
				id: held,
				state: "stored",
				picture: expect.stringMatching(/thumbnail\?f=[0-9a-f]{32}\.png$/),
			},
			{ id: bare, state: "queued" },
			{ id: "tiktok:gone", state: "not_found" },
		]);
		const later = async () =>
			(await post(path, { ids: [bare] })).body.items?.[0];
		await until(
			async () => (await later())?.state === "stored",
			"the fetched picture",
		);
		for (const address of [
			asked.body.items?.[0]?.picture ?? "",
			(await later())?.picture ?? "",
		]) {
			const picture = await ask(address);
			expect(picture.status).toBe(200);
			expect(picture.headers.get("content-type")).toBe("image/png");
			expect(picture.headers.get("content-security-policy")).toContain(
				"sandbox",
			);
			expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([
				...PNG,
			]);
			expect(
				refusal(await answer(await ask(address, undefined, false))),
			).toEqual(FORBIDDEN);
		}
		expect((await ask(at("tiktok:gone"))).status).toBe(404);

		// the lists every page on the remote address reads are the same for a device: no address of a stored picture
		for (const list of ["results", "saved"]) {
			const [mine, plain] = await Promise.all(
				[true, false].map(async (proof) =>
					(await ask(`/api/discover/${list}`, undefined, proof)).text(),
				),
			);
			expect(mine).toBe(plain);
			expect(mine).not.toContain("/thumbnail");
		}
	});

	test("a picture file of this Mac, a look-up at TikTok, a project by its folder, every account at once, a candidate's styles and the datasets stay the Mac's", async () => {
		const secret = join(root, "secret.png");
		writeFileSync(secret, "not for a phone");
		expect(
			refusal(
				await post("/api/discover/import", { url: VIDEO, thumbnail: secret }),
			),
		).toEqual({ status: 403, code: "socket_only" });
		expect(
			refusal(
				await post("/api/discover/import", {
					url: "https://www.tiktok.com/@fixture_account/video/123",
					tiktok_oembed: true,
				}),
			),
		).toEqual({ status: 403, code: "remote_forbidden" });
		// the finder's own records, one or many, with numbers and an agent's words: a phone gives a link and nothing else
		const known = daemon.referenceDiscovery.results().map((c) => c.id);
		const made = { url: SLOW, title: "지어낸 제목" };
		for (const body of [
			{ candidates: [made] },
			made,
			{ url: SLOW, interpretation: "지어낸 해석" },
			{
				url: SLOW,
				metrics: { views: 1, observed_at: "2026-12-23T00:00:00Z" },
			},
		])
			expect(refusal(await post("/api/discover/import", body))).toEqual(
				FORBIDDEN,
			);
		expect(daemon.referenceDiscovery.results().map((c) => c.id)).toEqual(known);
		for (const [path, body] of [
			["/api/discover/link", { project: root }],
			["/api/discover/accounts/refresh", {}],
			[
				`/api/discover/candidates/${encodeURIComponent(CANDIDATE)}/tag`,
				{ style: "dev-demo" },
			],
			["/api/discover/datasets", { path: root }],
			["/api/discover/datasets/x/rows/1/candidate", {}],
		] as const)
			expect({ path, ...refusal(await post(path, body)) }).toEqual({
				path,
				...FORBIDDEN,
			});
		for (const path of [
			`/api/discover/candidates/${encodeURIComponent(CANDIDATE)}`,
			"/api/discover/datasets",
		])
			expect({ path, ...refusal(await answer(await ask(path))) }).toEqual({
				path,
				...FORBIDDEN,
			});
	});
});

describe("가져가 분석 from an allowed device", () => {
	test("a new project: a name alone, in the daemon's own folder", async () => {
		const path = "/api/projects";
		expect(refusal(await post(path, { name: "새 영상" }, false))).toEqual(
			FORBIDDEN,
		);
		for (const body of [
			{ name: "새 영상", path: join(root, "elsewhere") },
			{ name: "새 영상", analysis: { url: VIDEO } },
			{ analysis: { url: VIDEO } },
			{ create: true },
		])
			expect({ body, ...refusal(await post(path, body)) }).toEqual({
				body,
				...FORBIDDEN,
			});
		for (const name of ["", "  ", "../밖", "a\\b", "가".repeat(129), 3, null])
			expect({ name, ...refusal(await post(path, { name })) }).toEqual({
				name,
				status: 400,
				code: "bad_params",
			});
		expect(daemon.projects.list()).toEqual([]);
		const made = await post(path, { name: " 새 영상 " });
		expect(made.status).toBe(200);
		expect(made.body.project?.name).toBe("새 영상");
		expect(daemon.projects.list().map((p) => p.dir)).toEqual([
			expect.stringContaining(`${projectsRoot}/`),
		]);
		const unnamed = await post(path);
		expect(unnamed.status).toBe(200);
		expect(existsSync(join(root, "elsewhere"))).toBe(false);
	});

	test("the same request again is the same project, and a new one once that has left the lists", async () => {
		const path = "/api/projects";
		const before = daemon.projects.list().length;
		const more = () => daemon.projects.list().length - before;
		const make = async (request_id: unknown) => {
			const { status, body } = await post(path, {
				name: "잃은 답",
				request_id,
			});
			return { status, code: body.error?.code, id: body.project?.id };
		};
		for (const wrong of [
			"short",
			"x".repeat(65),
			"with space",
			"a/b/c/d/e",
			12345678,
			null,
		])
			expect({ wrong, ...(await make(wrong)) }).toEqual({
				wrong,
				status: 400,
				code: "bad_params",
				id: undefined,
			});
		expect(more()).toBe(0);
		const first = await make("fixture-request-1");
		expect(first.status).toBe(200);
		expect(await make("fixture-request-1")).toEqual(first);
		expect(more()).toBe(1);
		const second = await make("fixture-request-2");
		expect(second.id).not.toBe(first.id);
		expect(more()).toBe(2);
		for (const id of [first.id, second.id]) daemon.projects.close(id ?? "");
		// what tells 가져가 분석 that the video of its earlier try is not in the lists any more
		expect(
			refusal(
				await post(
					`/api/discover/candidates/${encodeURIComponent(CANDIDATE)}/attach`,
					{ project_id: first.id },
				),
			).code,
		).toBe("project_not_open");
		const anew = await make("fixture-request-1");
		expect(anew.status).toBe(200);
		expect(anew.id).not.toBe(first.id);
		expect(more()).toBe(1);
		daemon.projects.close(anew.id ?? "");
	});

	test("the source goes into the project as one note, however often it is sent", async () => {
		const project = daemon.projects.list()[0];
		if (!project) throw new Error("no project");
		const path = `/api/discover/candidates/${encodeURIComponent(CANDIDATE)}/attach`;
		const body = { project_id: project.id };
		expect(refusal(await post(path, body, false))).toEqual(FORBIDDEN);
		expect(project.doc.notes ?? []).toEqual([]);
		for (let i = 0; i < 2; i++)
			expect((await post(path, body)).body.note_id).toBe(
				"discovery_youtube_abcdefghijk",
			);
		expect(project.doc.notes).toHaveLength(1);
		expect(project.doc.notes?.[0]?.text).toContain(VIDEO);
	});

	test("the download of one public video, by its canonical link", async () => {
		const project = daemon.projects.list()[0];
		if (!project) throw new Error("no project");
		const path = `/api/projects/${project.id}/jobs`;
		const body = {
			type: "reference.download",
			params: { url: `${VIDEO}?si=who-shared-it` },
		};
		expect(refusal(await post(path, body, false))).toEqual(FORBIDDEN);
		expect(daemon.jobs.list()).toEqual([]);
		const started = await post(path, body);
		expect(started.status).toBe(200);
		const done = await ended(started.body.job?.id ?? "");
		expect({ status: done.status, error: done.error }).toEqual({
			status: "done",
			error: null,
		});
		const reference = project.doc.assets.find((a) => a.kind === "reference");
		expect(reference?.props.source_url).toBe(VIDEO);
		// the candidate knows where it went, as after a download from the Mac's window
		expect(
			daemon.referenceDiscovery.candidate(CANDIDATE).downloads,
		).toMatchObject([{ project_dir: project.dir, asset_id: reference?.id }]);
	});

	test("asked again while it runs, the same download is given back; another link or project starts its own", async () => {
		const [project, other] = daemon.projects.list();
		if (!project || !other) throw new Error("two projects are needed");
		const start = async (id: string, url: string) => {
			const { body } = await post(`/api/projects/${id}/jobs`, {
				type: "reference.download",
				params: { url },
			});
			return body.job?.id ?? "";
		};
		const first = await start(project.id, SLOW);
		expect(await start(project.id, `${SLOW}?si=again`)).toBe(first);
		const elsewhere = await start(other.id, SLOW);
		expect(elsewhere).not.toBe(first);
		// the Mac's window starts what it is told to: its presses are not a phone's lost answers
		const mac = daemon.jobs.submit(
			project,
			"reference.download",
			{ url: SLOW },
			(id) => daemon.projects.get(id),
		).id;
		expect(mac).not.toBe(first);
		for (const id of [first, elsewhere, mac]) daemon.jobs.cancel(id);
		for (const id of [first, elsewhere, mac])
			expect((await ended(id)).status).toBe("canceled");
		// a download that ended is not the running one: the next ask starts again
		const again = await start(project.id, SLOW);
		expect(again).not.toBe(first);
		daemon.jobs.cancel(again);
		await ended(again);
	});

	test("a device the Mac turns off while its request is still arriving starts and keeps nothing", async () => {
		const project = daemon.projects.list()[0];
		if (!project) throw new Error("no project");
		const at = (action: string) =>
			`/api/discover/candidates/${encodeURIComponent(CANDIDATE)}/${action}`;
		const state = () => ({
			searches: daemon.referenceDiscovery.searches().length,
			memo: daemon.referenceDiscovery.candidate(CANDIDATE).user_notes,
			projects: daemon.projects.list().length,
			jobs: daemon.jobs.list().length,
			pictures: daemon.referenceDiscovery.thumbnailStatus().pending,
		});
		const late = daemon.referenceDiscovery.import({
			url: "https://www.tiktok.com/@fixture_account/video/7000000000000000002",
		}).id;
		const before = state();
		for (const [path, body] of [
			["/api/discover/search", { query: "늦은 검색", platform: "youtube" }],
			["/api/discover/import", { url: SLOW }],
			["/api/discover/thumbnails", { ids: [late] }],
			["/api/discover/accounts", { url: "https://www.youtube.com/@example" }],
			[at("save"), { user_notes: "늦은 메모" }],
			[at("attach"), { project_id: project.id }],
			["/api/projects", { name: "늦은 영상" }],
			[
				`/api/projects/${project.id}/jobs`,
				{ type: "reference.download", params: { url: SLOW } },
			],
		] as const)
			expect({
				path,
				...refusal(
					await answer(
						await turnedOffMidway(daemon, DEVICE.id, body, (stream) =>
							ask(path, stream),
						),
					),
				),
			}).toEqual({ path, status: 403, code: "tailnet_device_not_allowed" });
		expect(state()).toEqual(before);
	});

	test("no other job, no other key of this one, no other link", async () => {
		const project = daemon.projects.list()[0];
		if (!project) throw new Error("no project");
		const path = `/api/projects/${project.id}/jobs`;
		const before = daemon.jobs.list().length;
		const params = { url: VIDEO };
		const type = "reference.download";
		for (const body of [
			{},
			{ type: "export.render", params: {} },
			{ type: "reference.analyze", params: { confirm_paid: true } },
			{ type: "publish.upload", params: {} },
			{ type: "asset.fill_from_file", params: { path: "/etc/hosts" } },
			{ type, params: { ...params, provider: "yt-dlp" } },
			{ type, params, capcut: { backup: false } },
			{ type, params: [VIDEO] },
			{ type },
			{ type: [type], params },
		])
			expect({ body, ...refusal(await post(path, body)) }).toEqual({
				body,
				...FORBIDDEN,
			});
		for (const url of [
			undefined,
			"https://example.com/watch?v=abcdefghijk",
			"https://vm.tiktok.com/example",
			"https://127.0.0.1/shorts/abcdefghijk",
			"file:///etc/passwd",
			VIDEO.replace("https://", `https://${LOGIN}@`),
			"--exec=id",
		])
			expect({
				url,
				...refusal(await post(path, { type, params: { url } })),
			}).toEqual({ url, status: 400, code: "bad_params" });
		expect(daemon.jobs.list()).toHaveLength(before);
		// how it goes is in the project's own event stream: a job is not read or stopped by its id
		const id = daemon.jobs.list()[0]?.id ?? "";
		expect(refusal(await answer(await ask(`/api/jobs/${id}`)))).toEqual(
			FORBIDDEN,
		);
		expect(refusal(await post(`/api/jobs/${id}/cancel`))).toEqual(FORBIDDEN);
	});

	test("the rows are the tailnet's, one for each write the screen has and the picture of a card", () => {
		const rows = TAILNET_ROUTES.map((r) => `${r.method} ${r.path}`);
		expect(rows.filter((r) => r.includes(" /api/discover/")).sort()).toEqual([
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
		]);
	});
});
