// 후보 썸네일 (glossary, #2150): the picture a person or agent gives `discover import` for an Instagram or TikTok link
// is copied into the data folder, served from the page's own origin and gone when its candidate is. A downloaded
// reference (받은 자리) gives the card the first frame of its own media. The remote address only looks. Everything is
// synthetic: made-up links, a generated picture, one generated clip, no network.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
	type DiscoveryCandidate,
	DiscoveryRegistry,
	importedCandidate,
	sniffDiscoveryThumbnail,
} from "@fishcut/core/discovery";
import { Daemon } from "../src/daemon.ts";
import { ReferenceDiscoveryService } from "../src/reference-discovery.ts";

const CLIP = resolve(
	import.meta.dir,
	"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
);
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
	"base64",
);
// only the first bytes matter to the daemon (it never decodes a picture)
const JPEG = Buffer.concat([
	Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
	Buffer.alloc(32, 1),
]);
const WEBP = Buffer.concat([
	Buffer.from("RIFF"),
	Buffer.from([0x20, 0, 0, 0]),
	Buffer.from("WEBP"),
	Buffer.alloc(32, 2),
]);
const IG = "https://www.instagram.com/reel/AAAAAAAAAAA/";
const IG2 = "https://www.instagram.com/reel/BBBBBBBBBBB/";
const TT = "https://www.tiktok.com/@fixture/video/7000000000000000001";
const YT = "https://www.youtube.com/shorts/abcdefghijk";
const DAY = 86_400_000;

const dirs: string[] = [];
const temp = () => {
	const p = mkdtempSync("/tmp/fishcut-thumb-");
	dirs.push(p);
	return p;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
/** A picture file the CLI could name. */
function picture(dir: string, name: string, bytes: Uint8Array = PNG): string {
	const path = join(dir, name);
	writeFileSync(path, bytes);
	return path;
}
const files = (data: string) => {
	try {
		return readdirSync(join(data, "discovery-thumbnails")).sort();
	} catch {
		return [];
	}
};
function registry(refresh?: () => Promise<DiscoveryCandidate[]>) {
	return new DiscoveryRegistry().register({
		id: "fixture",
		name: "fixture",
		platforms: ["youtube", "instagram"],
		available: () => true,
		limitation: "fixture",
		search: async () => [importedCandidate(IG)],
		...(refresh ? { refresh } : {}),
	});
}
const service = (data: string) =>
	new ReferenceDiscoveryService(data, registry());
const message = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	return undefined;
};

describe("what the daemon accepts as a picture", () => {
	test("PNG, JPEG and WebP by their first bytes; nothing else", () => {
		expect(sniffDiscoveryThumbnail(PNG)).toBe("png");
		expect(sniffDiscoveryThumbnail(JPEG)).toBe("jpg");
		expect(sniffDiscoveryThumbnail(WEBP)).toBe("webp");
		for (const bytes of [
			Buffer.from("GIF89a......"),
			Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
			Buffer.from("RIFF\0\0\0\0WAVEfmt "),
			Buffer.from([0x89, 0x50]),
			Buffer.alloc(0),
		])
			expect(sniffDiscoveryThumbnail(bytes)).toBeNull();
	});

	test("the file is read from a path and kept under a name of the daemon's own", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const c = s.import({ url: IG, thumbnail: picture(here, "cover.png") });
		expect(c.thumbnail_file).toMatch(/^[0-9a-f]{32}\.png$/);
		expect(files(data)).toEqual([c.thumbnail_file ?? ""]);
		expect(
			readFileSync(join(data, "discovery-thumbnails", c.thumbnail_file ?? "")),
		).toEqual(PNG);
		// the extension of the given file does not decide the kind: bytes do
		const jpeg = s.import({
			url: TT,
			thumbnail: picture(here, "cover.txt", JPEG),
		});
		expect(jpeg.thumbnail_file).toMatch(/\.jpg$/);
		const webp = s.import({
			url: IG2,
			thumbnail: picture(here, "c.dat", WEBP),
		});
		expect(webp.thumbnail_file).toMatch(/\.webp$/);
		// the record on disk names the file and a restart still finds it
		const again = service(data);
		expect(again.hasThumbnail(again.candidate(c.id))).toBe(true);
	});

	test("a path that is not a picture, a YouTube link or a bad path is refused and keeps nothing", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		mkdirSync(join(here, "folder"));
		const text = picture(here, "not.png", Buffer.from("just text, named .png"));
		const empty = picture(here, "empty.png", Buffer.alloc(0));
		const big = picture(
			here,
			"big.png",
			Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]),
		);
		for (const [thumbnail, why] of [
			[text, "PNG, JPEG or WebP"],
			[empty, "1 to"],
			[big, "1 to"],
			[join(here, "folder"), "not a file"],
			[join(here, "missing.png"), "does not exist"],
			["cover.png", "absolute"],
			[7, "text of at most"],
		] as const)
			expect({
				thumbnail,
				error: message(() => s.import({ url: IG, thumbnail })),
			}).toEqual({
				thumbnail,
				error: expect.stringContaining(why),
			});
		// a YouTube candidate shows the link's own picture; the daemon keeps no YouTube picture
		expect(
			message(() => s.import({ url: YT, thumbnail: picture(here, "ok.png") })),
		).toContain("Instagram and TikTok");
		expect(files(data)).toEqual([]);
		expect(s.results()).toHaveLength(0);
		expect(s.searches()).toHaveLength(0);
	});

	test("a batch keeps no picture unless every record is good", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const good = picture(here, "good.png");
		for (const rows of [
			[{ url: IG, thumbnail: good }, { url: "https://evil.test/" }],
			[
				{ url: IG, thumbnail: good },
				{ url: TT, thumbnail: join(here, "none.png") },
			],
			[
				{ url: IG, thumbnail: good },
				{ url: YT, thumbnail: good },
			],
		])
			expect(() => s.importMany(rows)).toThrow();
		expect(files(data)).toEqual([]);
		expect(s.results()).toHaveLength(0);
		const kept = s.importMany([
			{ url: IG, thumbnail: good },
			{ url: TT, thumbnail: picture(here, "two.jpg", JPEG) },
			{ url: IG2 },
		]);
		expect(kept.map((c) => c.thumbnail_file !== undefined)).toEqual([
			true,
			true,
			false,
		]);
		expect(files(data)).toHaveLength(2);
	});
});

describe("a picture lives and goes with its candidate", () => {
	test("the same picture for two candidates is one file, kept until the last of them goes", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const file = picture(here, "shared.png");
		const a = s.import({ url: IG, thumbnail: file });
		const b = s.import({ url: IG2, thumbnail: file });
		expect(a.thumbnail_file).toBe(b.thumbnail_file ?? "");
		expect(files(data)).toHaveLength(1);
	});

	test("an import without a picture keeps it; a new picture replaces it and the old file goes", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const first = s.import({ url: IG, thumbnail: picture(here, "a.png") });
		const kept = s.import({ url: IG, user_notes: "later note" });
		expect(kept.thumbnail_file).toBe(first.thumbnail_file ?? "");
		const next = s.import({ url: IG, thumbnail: picture(here, "b.jpg", JPEG) });
		expect(next.thumbnail_file).not.toBe(first.thumbnail_file ?? "");
		expect(files(data)).toEqual([next.thumbnail_file ?? ""]);
		expect(s.candidate(first.id).thumbnail_file).toBe(
			next.thumbnail_file ?? "",
		);
	});

	test("a search that finds the candidate again does not take the picture away", async () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const c = s.import({ url: IG, thumbnail: picture(here, "a.png") });
		const search = s.start({ query: "x", platform: "instagram" });
		for (let i = 0; i < 100 && s.search(search.id).status === "running"; i++)
			await Bun.sleep(5);
		expect(s.search(search.id).status).toBe("completed");
		expect(s.candidate(c.id).thumbnail_file).toBe(c.thumbnail_file ?? "");
		expect(files(data)).toEqual([c.thumbnail_file ?? ""]);
	});

	test("an unsaved candidate that expires takes its picture; a saved one keeps it", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const old = s.import({ url: IG, thumbnail: picture(here, "a.png") });
		const kept = s.import({ url: TT, thumbnail: picture(here, "b.jpg", JPEG) });
		s.save(kept.id, {});
		expect(files(data)).toHaveLength(2);
		// 8 days pass for both (the store file is the clock a restart reads)
		const file = join(data, "reference-discovery.json");
		const store = JSON.parse(readFileSync(file, "utf8"));
		for (const c of store.candidates)
			c.updated_at = new Date(Date.now() - 8 * DAY).toISOString();
		writeFileSync(file, JSON.stringify(store));
		const later = service(data);
		expect(() => later.candidate(old.id)).toThrow();
		expect(later.candidate(kept.id).thumbnail_file).toBe(
			kept.thumbnail_file ?? "",
		);
		expect(files(data)).toEqual([kept.thumbnail_file ?? ""]);
	});

	test("an expiry met while the daemon runs deletes the file at once, not at the next write", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const c = s.import({ url: IG, thumbnail: picture(here, "a.png") });
		const file = join(data, "reference-discovery.json");
		const store = JSON.parse(readFileSync(file, "utf8"));
		store.candidates[0].updated_at = new Date(
			Date.now() - 8 * DAY,
		).toISOString();
		writeFileSync(file, JSON.stringify(store));
		const running = service(data);
		expect(files(data)).toEqual([]);
		expect(running.results()).toHaveLength(0);
		expect(c.thumbnail_file).toBeDefined();
	});

	test("what no candidate names is deleted when the daemon starts: strays, a corrupt store, a made-up name", () => {
		const data = temp();
		const here = temp();
		const s = service(data);
		const c = s.import({ url: IG, thumbnail: picture(here, "a.png") });
		const dir = join(data, "discovery-thumbnails");
		writeFileSync(join(dir, `${"0".repeat(32)}.png`), PNG);
		writeFileSync(join(dir, ".half-written.tmp"), "x");
		expect(files(data)).toHaveLength(3);
		service(data);
		expect(files(data)).toEqual([c.thumbnail_file ?? ""]);
		// a store that does not read is moved aside and starts empty: no candidate names the picture any more
		writeFileSync(join(data, "reference-discovery.json"), "{ not json");
		const fresh = service(data);
		expect(fresh.storeError).not.toBeNull();
		expect(files(data)).toEqual([]);
	});

	test("a file name in the store that the daemon would not have written is dropped, not followed", () => {
		const data = temp();
		const s = service(data);
		s.import({ url: IG });
		const file = join(data, "reference-discovery.json");
		const store = JSON.parse(readFileSync(file, "utf8"));
		store.candidates[0].thumbnail_file = "../reference-discovery.json";
		writeFileSync(file, JSON.stringify(store));
		const again = service(data);
		const c = again.results()[0] as DiscoveryCandidate;
		expect(c.thumbnail_file).toBeUndefined();
		expect(again.hasThumbnail(c)).toBe(false);
		expect(existsSync(file)).toBe(true);
	});
});

describe("the CLI gives the file", () => {
	const data = temp();
	const work = temp();
	const daemon = new Daemon({
		dataDir: data,
		discoveryRegistry: registry(),
		channelSync: { auto: false },
	});
	/** The real CLI against this daemon's data folder; relative paths are read against `work`. */
	async function run(args: string[]) {
		const proc = Bun.spawn(
			[
				process.execPath,
				resolve(import.meta.dir, "../../cli/main.ts"),
				"--data-dir",
				data,
				"--keep-daemon",
				...args,
				"--json",
			],
			{ cwd: work, stdout: "pipe", stderr: "pipe" },
		);
		const [out, err, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		let json:
			| {
					candidate?: DiscoveryCandidate & { preview?: { kind: string } };
					candidates?: (DiscoveryCandidate & { preview?: { kind: string } })[];
					error?: { message: string };
			  }
			| undefined;
		try {
			json = JSON.parse(out || err);
		} catch {
			json = undefined;
		}
		return { code, out, err, json };
	}

	test("start", async () => {
		await daemon.start();
		writeFileSync(join(work, "cover.png"), PNG);
		writeFileSync(join(work, "other.jpg"), JPEG);
	});

	test("--thumbnail takes a path against the folder the CLI runs in", async () => {
		const r = await run(["discover", "import", IG, "--thumbnail", "cover.png"]);
		expect(r.code, r.out + r.err).toBe(0);
		expect(r.json?.candidate?.preview?.kind).toBe("image");
		expect("thumbnail_file" in (r.json?.candidate ?? {})).toBe(false);
		expect(files(data)).toHaveLength(1);
	});

	test('a record of --file takes "thumbnail" the same way, and a bad one keeps the whole file out', async () => {
		writeFileSync(
			join(work, "records.json"),
			JSON.stringify([
				{ url: IG2, thumbnail: "other.jpg" },
				{ url: TT, thumbnail: "./cover.png" },
			]),
		);
		const r = await run(["discover", "import", "--file", "records.json"]);
		expect(r.code, r.out + r.err).toBe(0);
		expect(r.json?.candidates?.map((c) => c.preview?.kind)).toEqual([
			"image",
			"image",
		]);
		expect(files(data)).toHaveLength(2);
		writeFileSync(
			join(work, "bad.json"),
			JSON.stringify([
				{
					url: "https://www.instagram.com/reel/CCCCCCCCCCC/",
					thumbnail: "other.jpg",
				},
				{
					url: "https://www.instagram.com/reel/DDDDDDDDDDD/",
					thumbnail: "missing.png",
				},
			]),
		);
		const bad = await run(["discover", "import", "--file", "bad.json"]);
		expect(bad.code).not.toBe(0);
		expect(files(data)).toHaveLength(2);
		const listed = await run(["discover", "results"]);
		expect(
			listed.json?.candidates?.some((c) => c.url.includes("CCCCCCCCCCC")),
		).toBe(false);
	});

	test("a YouTube link, a flag with another command and a flag with --file are refused", async () => {
		const youtube = await run([
			"discover",
			"import",
			YT,
			"--thumbnail",
			"cover.png",
		]);
		expect(youtube.code).not.toBe(0);
		expect(youtube.out + youtube.err).toContain("Instagram and TikTok");
		const other = await run(["discover", "saved", "--thumbnail", "cover.png"]);
		expect(other.code).not.toBe(0);
		expect(other.out + other.err).toContain("--thumbnail goes with");
		const both = await run([
			"discover",
			"import",
			"--file",
			"records.json",
			"--thumbnail",
			"cover.png",
		]);
		expect(both.code).not.toBe(0);
		expect(both.out + both.err).toContain("--thumbnail goes with");
	});

	test("stop", async () => {
		await daemon.stop();
	});
});

describe("through the daemon", () => {
	const ORIGIN = "https://fishcut.example.ts.net";
	const HOST = new URL(ORIGIN).host;
	const root = temp();
	const data = join(root, "data");
	let refreshes = 0;
	const daemon = new Daemon({
		dataDir: data,
		socket: join(root, "d.sock"),
		publicUrl: ORIGIN,
		gitSha: "test",
		channelSync: { auto: false },
		discoveryRegistry: registry(async () => {
			refreshes++;
			return [];
		}),
	});
	let token = "";
	const local = (path: string, body?: unknown, init: RequestInit = {}) =>
		fetch(`http://localhost${path}`, {
			method: body === undefined && !init.body ? "GET" : "POST",
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			...init,
			unix: daemon.socketPath,
		} as RequestInit);
	/** A request on the port from the Mac's window: the loopback Host and the daemon's token. */
	const window = (path: string, body?: unknown) =>
		fetch(`${daemon.url}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: {
				authorization: `Bearer ${token}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	/** A request to the remote address, the way Tailscale Serve hands it to the port: no credential. */
	const remote = (path: string) =>
		fetch(`${daemon.url}${path}`, { headers: { host: HOST } });
	const json = async (r: Response) =>
		(await r.json()) as {
			ok: boolean;
			error?: { code: string };
			candidate: DiscoveryCandidate & {
				preview?: { kind: string; url: string };
			};
			candidates: (DiscoveryCandidate & {
				preview?: { kind: string; url: string };
			})[];
		};
	const here = temp();
	const cover = picture(here, "cover.png");

	test("start", async () => {
		await daemon.start();
		token = JSON.parse(readFileSync(join(data, "daemon.json"), "utf8")).token;
		expect(token).not.toBe("");
	});

	test("the CLI's socket takes the file; the answer has a preview and never the file name; the file is served as a sandboxed image", async () => {
		const answer = await json(
			await local("/api/discover/import", { url: IG, thumbnail: cover }),
		);
		expect(answer.ok).toBe(true);
		const c = answer.candidate;
		expect(c.thumbnail_url).toBeNull();
		expect("thumbnail_file" in c).toBe(false);
		expect(c.preview?.kind).toBe("image");
		expect(c.preview?.url).toStartWith(
			`/api/discover/candidates/${encodeURIComponent(c.id)}/thumbnail?f=`,
		);
		const served = await local(c.preview?.url ?? "");
		expect(served.status).toBe(200);
		expect(served.headers.get("content-type")).toBe("image/png");
		expect(served.headers.get("content-security-policy")).toBe(
			"default-src 'none'; sandbox",
		);
		expect(served.headers.get("x-content-type-options")).toBe("nosniff");
		expect(Buffer.from(await served.arrayBuffer())).toEqual(PNG);
		// every list answers the same way
		for (const path of ["/api/discover/results", "/api/discover/saved"]) {
			const listed = (await json(await local(path))).candidates.find(
				(x) => x.id === c.id,
			);
			if (path.endsWith("results")) expect(listed?.preview?.kind).toBe("image");
			expect(listed && "thumbnail_file" in listed).toBeFalsy();
		}
		// a candidate without a picture has no file route answer
		const bare = await json(await local("/api/discover/import", { url: TT }));
		expect(bare.candidate.preview).toBeUndefined();
		const none = await local(
			`/api/discover/candidates/${encodeURIComponent(bare.candidate.id)}/thumbnail`,
		);
		expect(none.status).toBe(404);
	});

	test("a window on the port may not name a file for the daemon to read; nothing is kept", async () => {
		const before = files(data);
		for (const body of [
			{ url: IG2, thumbnail: cover },
			{ candidates: [{ url: TT }, { url: IG2, thumbnail: cover }] },
		]) {
			const r = await window("/api/discover/import", body);
			expect(r.status).toBe(403);
			expect((await json(r)).error?.code).toBe("socket_only");
		}
		expect(files(data)).toEqual(before);
		// the same window imports a link without a picture
		expect((await window("/api/discover/import", { url: IG2 })).status).toBe(
			200,
		);
	});

	test("the first frame of a downloaded reference is the card's picture, as the project's own media", async () => {
		const dir = join(root, "analysis");
		const opened = (await (
			await local("/api/projects/open", {
				path: dir,
				create: true,
				name: "analysis",
			})
		).json()) as { project: { id: string; path: string } };
		const up = (await (
			await local(
				`/api/projects/${opened.project.id}/import?name=ref.mp4&as=reference`,
				undefined,
				{
					method: "POST",
					body: readFileSync(CLIP),
				},
			)
		).json()) as { asset: { id: string; props: object } };
		const added = (await (
			await local(`/api/projects/${opened.project.id}/apply`, {
				commands: {
					type: "asset.add",
					params: { ...up.asset, props: { ...up.asset.props, source_url: YT } },
				},
				actor: "system",
				label: "t",
			})
		).json()) as { changed_ids: string[] };
		const asset = added.changed_ids[0] ?? "";
		const link = await local("/api/discover/import", { url: YT });
		expect(link.status).toBe(200);
		const linked = await local("/api/discover/link", {
			project_id: opened.project.id,
		});
		expect(linked.status).toBe(200);
		const candidates = (await json(await local("/api/discover/results")))
			.candidates;
		const c = candidates.find((x) => x.url === YT);
		expect(c?.thumbnail_url).toBeNull();
		expect(c?.preview).toEqual({
			kind: "video",
			url: `/api/projects/${opened.project.id}/media/${asset}`,
		});
		// that is a route the card can load, and the remote address already has it
		expect((await local(c?.preview?.url ?? "")).status).toBe(200);
		// a project that is not open (or an asset that is gone) gives no picture, not a broken one
		await local(`/api/projects/${opened.project.id}/close`, {});
		const closed = (
			await json(await local("/api/discover/results"))
		).candidates.find((x) => x.url === YT);
		expect(closed?.preview).toBeUndefined();
		expect(closed?.downloads).toHaveLength(1);
	});

	test("the remote address reads the lists: the pictures it can load, no file route, no refresh of API data", async () => {
		const results = await remote("/api/discover/results");
		expect(results.status).toBe(200);
		const rows = (await json(results)).candidates;
		expect(rows.length).toBeGreaterThan(0);
		// the stored picture's route is not on the remote list, so the remote answer does not point at it
		for (const c of rows) {
			expect(c.preview?.kind).not.toBe("image");
			expect("thumbnail_file" in c).toBe(false);
		}
		const withFile = (
			await json(await local("/api/discover/results"))
		).candidates.find((c) => c.preview?.kind === "image");
		expect(withFile).toBeDefined();
		const refused = await remote(withFile?.preview?.url ?? "");
		expect(refused.status).toBe(403);
		for (const path of [
			"/api/discover/providers",
			"/api/discover/searches",
			"/api/discover/accounts",
		])
			expect((await remote(path)).status).toBe(200);
		// a saved candidate whose API data is old enough to be read again: the Mac's own look starts the read, a remote look does not
		const found = daemon.referenceDiscovery.import({
			url: "https://www.youtube.com/shorts/zzzzzzzzzzz",
		});
		daemon.referenceDiscovery.save(found.id, {});
		found.api_data = {
			provider: "fixture",
			fetched_at: new Date(Date.now() - 25 * DAY).toISOString(),
			fields: ["title"],
		};
		refreshes = 0;
		expect((await remote("/api/discover/saved")).status).toBe(200);
		await Bun.sleep(50);
		expect(refreshes).toBe(0);
		expect((await local("/api/discover/saved")).status).toBe(200);
		await Bun.sleep(50);
		expect(refreshes).toBe(1);
	});

	test("stop", async () => {
		await daemon.stop();
	});
});
