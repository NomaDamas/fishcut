// A daemon whose keychain gives no answer (#2900): what macOS does to one that keeps running across a logout. `security` then ends
// with the code of a missing item for every item, so the daemon took each channel for disconnected and each key for unset. The
// real daemon runs here with a stand-in `security` that says what macOS said, on a data folder with two channels and data from
// Instagram. What reads a list goes on without the keys; what acts says why it stops; nothing is deleted. The same lists on a
// daemon whose keychain is locked (one started over SSH), where they failed whole.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DiscoveryRegistry } from "@fishcut/core/discovery";
import { INSTAGRAM_FOLLOW_PROVIDER } from "@fishcut/core/discovery/follow";
import { PublishingStore } from "@fishcut/core/publishing";
import {
	ITEM_MISSING_EXIT,
	LOCKED_EXIT,
	NO_ANSWER,
	standInSecurity,
} from "../../../packages/core/providers/test/security-answers.ts";
import { ReferenceDiscoveryService } from "../src/reference-discovery.ts";

const root = join(import.meta.dir, "../../..");
const CHANNELS = ["ch_fixture_ig", "ch_fixture_yt"];

/** The parts of the daemon's answers that these tests read. */
interface Answer {
	readonly models: readonly { runs: string; state: string }[];
	readonly sources: readonly { key_required: boolean }[];
	readonly providers: readonly {
		runs: string;
		key_name?: string;
		connection: string;
		error: { code: string } | null;
	}[];
	readonly provider: Answer["providers"][number];
	readonly keys: readonly { present: boolean }[];
	readonly project: { id: string };
	readonly error: { code: string; message: string };
}

/** Two saved channels, and a reel that Instagram's API described while the channel was connected. */
async function seed(data: string): Promise<void> {
	const store = new PublishingStore(join(data, "publishing"));
	for (const id of CHANNELS) {
		const platform = id.endsWith("ig") ? "instagram" : "youtube";
		store.saveChannel({
			id,
			platform,
			name: `Fixture ${platform}`,
			createdAt: "2026-12-20T00:00:00.000Z",
			connectedAt: "2026-12-20T00:00:00.000Z",
			account: { id: `account-${platform}`, title: `Fixture ${platform}` },
		});
	}
	const references = new ReferenceDiscoveryService(
		data,
		new DiscoveryRegistry(),
		{
			readers: {
				instagram: {
					connected: () => true,
					read: async (username) => ({
						business_discovery: {
							username,
							name: "Fixture",
							media: {
								data: [
									{
										id: "1",
										permalink: "https://www.instagram.com/reel/FIXTURE_001/",
										media_product_type: "REELS",
										caption: "Caption",
										timestamp: new Date().toISOString(),
										like_count: 10,
										comments_count: 1,
										view_count: 500,
									},
								],
							},
						},
					}),
				},
			},
			options: { auto: false, gapMs: 0 },
		},
	);
	await references.follow.follow({ url: "@someone", platform: "instagram" });
	await references.follow.refresh("instagram:someone");
	references.stop();
}

interface Running {
	readonly dir: string;
	readonly data: string;
	/** One request with the daemon's token, on its port or (as the CLI does) on its socket. */
	readonly api: (
		method: string,
		path: string,
		body?: object,
		on?: "port" | "socket",
	) => Promise<{ status: number; body: Answer }>;
	readonly stop: () => Promise<void>;
}

/** The daemon on a data folder of its own that `prepare` filled, where `security` gives these answers. */
async function start(
	says: Parameters<typeof standInSecurity>[1],
	prepare: (data: string) => Promise<void> = async () => {},
): Promise<Running> {
	const dir = mkdtempSync("/tmp/fishcut-no-keychain-");
	const data = join(dir, "data");
	const socket = join(dir, "d.sock");
	await prepare(data);
	const daemon = Bun.spawn(
		[process.execPath, "apps/server/main.ts", "--socket", socket],
		{
			cwd: root,
			env: {
				PATH: `${standInSecurity(dir, says)}:${process.env.PATH}`,
				HOME: dir,
				TMPDIR: dir,
				FISHCUT_DATA_DIR: data,
				FISHCUT_SOCKET: socket,
				FISHCUT_API_FAKE_ONLY: "1",
				// a local address, so the search gets as far as its key; nothing listens there
				FISHCUT_API_BASE_PEXELS: "http://127.0.0.1:9",
				// were the stand-in not the program that runs, this name would find nothing of the person's
				FISHCUT_KEYCHAIN_SERVICE: `fishcut-test-no-answer-${process.pid}`,
				FISHCUT_CHANNEL_SYNC: "off",
				FISHCUT_WEB_SYNC: "off",
				FISHCUT_EXIT_WITH_PID: String(process.pid),
				FISHCUT_BUILD_STAMP: process.env.FISHCUT_BUILD_STAMP,
				PI_OFFLINE: "1",
				PI_CODING_AGENT_DIR: join(dir, "pi"),
			},
			stdout: "ignore",
			stderr: "ignore",
		},
	);
	const stop = async () => {
		daemon.kill();
		await daemon.exited;
		rmSync(dir, { recursive: true, force: true });
	};
	const file = join(data, "daemon.json");
	for (const end = Date.now() + 20_000; !existsSync(file); ) {
		if (Date.now() > end) {
			await stop();
			throw new Error("the daemon did not start");
		}
		await Bun.sleep(30);
	}
	const { url, token } = await Bun.file(file).json();
	return {
		dir,
		data,
		stop,
		api: async (method, path, body, on = "port") => {
			const res = await fetch(url + path, {
				method,
				headers: { authorization: `Bearer ${token}` },
				...(body ? { body: JSON.stringify(body) } : {}),
				...(on === "socket" ? { unix: socket } : {}),
			});
			return { status: res.status, body: await res.json() };
		},
	};
}

describe.skipIf(process.platform !== "darwin")(
	"a daemon whose keychain gives no answer",
	() => {
		let daemon: Running;
		const api: Running["api"] = (...request) => daemon.api(...request);

		/** The candidates on disk that still hold what Instagram gave. */
		const fromInstagram = (): number =>
			JSON.parse(
				readFileSync(join(daemon.data, "reference-discovery.json"), "utf8"),
			).candidates.filter(
				(c: { api_data?: { provider: string } }) =>
					c.api_data?.provider === INSTAGRAM_FOLLOW_PROVIDER,
			).length;
		const saved = () =>
			new PublishingStore(join(daemon.data, "publishing"))
				.state()
				.channels.map((c) => c.id);

		beforeAll(async () => {
			const silent = { exit: ITEM_MISSING_EXIT, stderr: NO_ANSWER };
			daemon = await start({ item: silent, value: silent }, seed);
		});
		afterAll(() => daemon?.stop());

		test("lists still answer: what runs on this computer or needs no key stays usable", async () => {
			const models = await api("GET", "/api/models");
			expect(models.status).toBe(200);
			const states = models.body.models
				.filter((m) => m.runs === "local")
				.map((m) => m.state);
			expect(states).toContain("configured");
			for (const path of ["/api/audio-search", "/api/visual-search"]) {
				const sources = await api("GET", `${path}/sources`);
				expect(sources.status, path).toBe(200);
				expect(
					sources.body.sources.some((s) => !s.key_required),
					path,
				).toBe(true);
			}
			expect((await api("GET", "/api/discover/providers")).status).toBe(200);
		});

		test("a provider that needs a key says why it cannot be used, and never that the key is missing", async () => {
			const { status, body } = await api("GET", "/api/providers");
			expect(status).toBe(200);
			const cloud = body.providers.filter(
				(p) => p.runs === "api" && p.key_name,
			);
			expect(cloud.length).toBeGreaterThan(5);
			for (const p of cloud)
				expect(p, p.key_name).toMatchObject({
					connection: "unreachable",
					error: { code: "keychain_unavailable" },
				});
			// the one a person opens, and the one whose list is asked for again
			for (const [method, path] of [
				["GET", "/api/providers/elevenlabs"],
				["POST", "/api/providers/elevenlabs/refresh"],
			] as const) {
				const one = await api(method, path);
				expect(one.status, path).toBe(200);
				expect(one.body.provider, path).toMatchObject({
					connection: "unreachable",
					error: { code: "keychain_unavailable" },
				});
			}
		});

		test("what reads a token or a key says why it stops, and what to do", async () => {
			const opened = await api(
				"POST",
				"/api/projects/open",
				{ path: join(daemon.dir, "short"), create: true },
				"socket",
			);
			const project = opened.body.project.id;
			for (const [method, path, body] of [
				["GET", "/api/keys"],
				["POST", "/api/keys/check", {}],
				["POST", "/api/keys/OPENROUTER_API_KEY/check", {}],
				["GET", "/api/publishing"],
				["GET", "/api/publishing/metrics"],
				[
					"GET",
					"/api/visual-search?q=sea&source=pexels&kind=photo&orientation=any",
				],
				[
					"POST",
					"/api/discover/search",
					{ query: "sea", platform: "youtube", period: "month" },
				],
				[
					"POST",
					`/api/projects/${project}/jobs`,
					{
						type: "image.generate",
						params: { prompt: "sea", model: "openrouter-gpt-image-2" },
					},
				],
				["POST", `/api/publishing/channels/${CHANNELS[1]}/disconnect`, {}],
			] as const) {
				const answer = await api(method, path, body, "socket");
				expect(answer.body, path).toMatchObject({
					ok: false,
					error: { code: "keychain_unavailable" },
				});
				expect(answer.status, path).toBe(503);
				expect(answer.body.error.message, path).toContain("`stop`");
			}
			// the refused disconnect took nothing away: neither the channel nor, unseen, a token left behind
			expect(saved()).toEqual(CHANNELS);
		});

		test("nothing is deleted: the reads keep what Instagram gave, a sync blames no connection", async () => {
			expect(fromInstagram()).toBe(1);
			for (const path of ["results", "saved", "accounts", "searches"])
				expect((await api("GET", `/api/discover/${path}`)).status, path).toBe(
					200,
				);
			expect(fromInstagram()).toBe(1);
			const synced = await api("POST", "/api/publishing/sync", {
				channel: CHANNELS[1],
			});
			expect(JSON.stringify(synced.body)).toContain("keychain_unavailable");
			expect(JSON.stringify(synced.body)).not.toContain("not_connected");
		});
	},
);

test.skipIf(process.platform !== "darwin")(
	"a daemon whose keychain is locked lists the models of this computer and the keys that are there",
	async () => {
		const daemon = await start({
			item: { exit: 0 },
			value: { exit: LOCKED_EXIT },
		});
		try {
			// twice, the keys in between: a refused value must not turn into a key that cannot be listed
			for (let i = 0; i < 2; i++) {
				const models = await daemon.api("GET", "/api/models");
				expect(models.status).toBe(200);
				expect(
					models.body.models.some(
						(m) => m.runs === "local" && m.state === "configured",
					),
				).toBe(true);
				const keys = await daemon.api("GET", "/api/keys");
				expect(keys.status).toBe(200);
				expect(keys.body.keys.every((k) => k.present)).toBe(true);
			}
			const { body } = await daemon.api("GET", "/api/providers/elevenlabs");
			expect(body.provider).toMatchObject({
				connection: "unreachable",
				error: {
					code: "keychain_unavailable",
					message: expect.stringContaining("unlock it"),
				},
			});
		} finally {
			await daemon.stop();
		}
	},
);
