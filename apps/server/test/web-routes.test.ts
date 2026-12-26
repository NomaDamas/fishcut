// The routes the web app reads (F6): the built app at `/` behind the token or window session, the fonts, a
// project's asset files with byte ranges, and the HarfBuzz layout table the page plans text with.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { hashPlan, Planner, tableLayouter } from "@fishcut/core/planner";
import { Daemon } from "../src/daemon.ts";
import { fontDirs, scanFonts } from "../src/export/fonts.ts";
import { fontLayouter } from "../src/export/render.ts";
import { inside } from "../src/files.ts";

const CLIP = resolve(
	import.meta.dir,
	"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
);
const root = mkdtempSync(join("/tmp", "fc-web."));
const web = join(root, "web");
const projectDir = join(root, "project");
let daemon: Daemon;
let token = "";
let doc: VideoDocument;

function fixture(): VideoDocument {
	const kinds = createDefaultKinds();
	const bytes = readFileSync(CLIP);
	const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
	return {
		...createDocument({
			name: "routes",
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
			createAsset(kinds, {
				id: "missing",
				kind: "video",
				source: { root: "project", path: "media/gone.mp4", sha256 },
				props: {
					duration_us: 2_000_000,
					width: 540,
					height: 960,
					has_audio: false,
				},
			}),
			...(
				[
					["svg", "media/x.svg"],
					["page", "media/x.html"],
					["png", "media/x.png"],
				] as const
			).map(([id, path]) =>
				createAsset(kinds, {
					id,
					kind: "image",
					source: { root: "project", path, sha256 },
					props: { width: 1, height: 1 },
				}),
			),
			createAsset(kinds, {
				id: "title",
				kind: "text",
				props: {
					text: "한글 자막 배치",
					font_family: "Pretendard",
					font_weight: 600,
					font_size: 48,
				},
			}),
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
			createTrack({
				id: "t",
				type: "visual",
				layer: 1,
				segments: [
					createSegment(kinds, {
						id: "s-title",
						kind: "text",
						asset_id: "title",
						at_us: 500_000,
						duration_us: 500_000,
						props: {},
					}),
				],
			}),
		],
	};
}

const api = (path: string, init: RequestInit = {}) =>
	fetch(`${daemon.url}${path}`, {
		...init,
		headers: { authorization: `Bearer ${token}`, ...init.headers },
	});

beforeAll(async () => {
	mkdirSync(web, { recursive: true });
	writeFileSync(
		join(web, "index.html"),
		"<!doctype html><title>fishcut</title>",
	);
	writeFileSync(join(web, "app-abcdef12.js"), "console.log(1)");
	mkdirSync(join(projectDir, "media"), { recursive: true });
	copyFileSync(CLIP, join(projectDir, "media/clip.mp4"));
	writeFileSync(
		join(projectDir, "media/x.svg"),
		'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
	);
	writeFileSync(join(projectDir, "media/x.html"), "<script>alert(1)</script>");
	writeFileSync(
		join(projectDir, "media/x.png"),
		new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
	);
	doc = fixture();
	writeFileSync(join(projectDir, "document.json"), serializeDocument(doc));
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: web,
		gitSha: "test",
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
	const opened = await api("/api/projects/open", {
		method: "POST",
		body: JSON.stringify({ path: projectDir }),
	});
	expect(opened.status).toBe(200);
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("web app files", () => {
	test("project list revalidates unchanged card data with its ETag", async () => {
		const first = await api("/api/projects");
		expect(first.status).toBe(200);
		const etag = first.headers.get("etag");
		expect(etag).toMatch(/^"[a-f0-9]{64}"$/);
		expect(first.headers.get("cache-control")).toBe(
			"private, max-age=0, must-revalidate",
		);
		const second = await api("/api/projects", {
			headers: { "if-none-match": etag ?? "" },
		});
		expect(second.status).toBe(304);
		expect(second.headers.get("etag")).toBe(etag);
	});

	test("index.html at / and client routes, with the page's CSP; hashed bundle files cacheable", async () => {
		for (const path of ["/", "/p/some-id"]) {
			const res = await api(path);
			expect(res.status).toBe(200);
			expect(res.headers.get("content-type")).toContain("text/html");
			expect(res.headers.get("content-security-policy")).toContain(
				"default-src 'self'",
			);
			expect(await res.text()).toContain("<title>fishcut</title>");
		}
		const app = await api("/");
		expect(app.headers.get("content-security-policy")).not.toContain("sandbox");
		expect(app.headers.get("content-disposition")).toBeNull();
		const imagePolicy = app.headers
			.get("content-security-policy")
			?.split(";")
			.find((part) => part.trim().startsWith("img-src"))
			?.trim();
		expect(imagePolicy).toBe("img-src 'self' data: blob: https://i.ytimg.com");
		expect(app.headers.get("content-security-policy")).toContain(
			"connect-src 'self'",
		);
		const js = await api("/app-abcdef12.js");
		expect(js.headers.get("content-type")).toContain("text/javascript");
		expect(js.headers.get("content-disposition")).toBeNull();
		expect(js.headers.get("cache-control")).toContain("immutable");
		expect((await api("/nope.js")).status).toBe(404);
	});

	test("the app needs the token or a window session like every other route", async () => {
		const bare = await fetch(`${daemon.url}/`);
		expect(bare.status).toBe(401);
		const launch = await fetch(daemon.launchUrl, { redirect: "manual" });
		expect(launch.status).toBe(303);
		expect(launch.headers.get("set-cookie") ?? "").not.toContain(token);
		const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		const page = await fetch(`${daemon.url}/`, { headers: { cookie } });
		expect(page.status).toBe(200);
	});

	test("a configured public origin is a direct remote browser link", async () => {
		const remoteOrigin = "https://fishcut.example.ts.net";
		const remote = new Daemon({
			dataDir: join(root, "remote-data"),
			socket: join(root, "remote.sock"),
			webDir: web,
			publicUrl: remoteOrigin,
			gitSha: "test",
		});
		remote.start();
		try {
			expect(remote.publicUrl).toBe(remoteOrigin);
			// The desktop window on this machine keeps the loopback launch (#1810).
			expect(remote.launchUrl).toStartWith(`${remote.url}/launch?key=`);
			const response = await fetch(`${remote.url}/`, {
				headers: {
					host: "fishcut.example.ts.net",
					origin: remoteOrigin,
				},
			});
			expect(response.status).toBe(200);
		} finally {
			await remote.stop();
		}
	});

	test("a missing build is a 503 naming the build command", async () => {
		const other = new Daemon({
			dataDir: join(root, "data2"),
			socket: join(root, "d2.sock"),
			webDir: join(root, "none"),
			gitSha: "test",
		});
		other.start();
		try {
			const t = JSON.parse(
				readFileSync(join(root, "data2/daemon.json"), "utf8"),
			).token;
			const res = await fetch(`${other.url}/`, {
				headers: { authorization: `Bearer ${t}` },
			});
			expect(res.status).toBe(503);
			const body = (await res.json()) as {
				error: { code: string; message: string };
			};
			expect(body.error.code).toBe("web_not_built");
			expect(body.error.message).toContain("bun apps/web/build.ts");
		} finally {
			await other.stop();
		}
	});

	test("inside() keeps paths in their folder", () => {
		expect(inside("/a/b", "c/d.mp4")).toBe("/a/b/c/d.mp4");
		expect(inside("/a/b", "../x")).toBeUndefined();
		expect(inside("/a/b", "/etc/passwd")).toBeUndefined();
		expect(inside("/a/b", "")).toBeUndefined();
	});
});

describe("fonts", () => {
	test("the text layout names its fonts; the font route serves the picked file in a sandbox", async () => {
		const res = (await (
			await api(`/api/projects/${doc.id}/text-layout`)
		).json()) as {
			fonts: { family: string; weight: number; url: string }[];
		};
		expect(res.fonts).toEqual([
			{
				family: "Pretendard",
				weight: 600,
				url: expect.stringMatching(
					new RegExp(
						`^/api/projects/${doc.id}/fonts/Pretendard/600\\?v=[0-9a-f]{64}$`,
					),
				),
			},
		]);
		const oldUrl = res.fonts[0]?.url ?? "";
		const legacyPath = oldUrl.split("?")[0] as string;
		expect((await api(legacyPath)).status).toBe(200);
		expect((await api(`${legacyPath}?v=stale`)).status).toBe(404);
		const font = await api(res.fonts[0]?.url ?? "");
		expect(font.status).toBe(200);
		expect(font.headers.get("content-type")).toBe("font/otf");
		expect(font.headers.get("content-security-policy")).toBe(
			"default-src 'none'; sandbox",
		);
		expect((await font.arrayBuffer()).byteLength).toBe(
			readFileSync(
				resolve(
					import.meta.dir,
					"../../../packages/core/library/fonts/Pretendard-SemiBold.otf",
				),
			).length,
		);
		expect((await api(`/api/projects/${doc.id}/fonts/Nope/400`)).status).toBe(
			404,
		);
		expect(
			(await api(`/api/projects/${doc.id}/fonts/Pretendard/x`)).status,
		).toBe(404);
	});
	test("refreshing an unchanged document selects the new font generation for the same family and weight", async () => {
		const layout = async () =>
			(await (await api(`/api/projects/${doc.id}/text-layout`)).json()).fonts[0]
				.url as string;
		const old = await layout();
		const file = join(projectDir, "fonts", "Pretendard-SemiBold.otf");
		mkdirSync(join(projectDir, "fonts"), { recursive: true });
		try {
			copyFileSync(
				join(fontDirs(projectDir)[1] as string, "Pretendard-Regular.otf"),
				file,
			);
			const next = await layout();
			expect(next).not.toBe(old);
			expect(next.split("?")[0]).toBe(old.split("?")[0]);
			expect((await api(old)).status).toBe(404);
			expect(new Uint8Array(await (await api(next)).arrayBuffer())).toEqual(
				new Uint8Array(readFileSync(file)),
			);
		} finally {
			rmSync(file, { force: true });
		}
		expect(await layout()).toBe(old);
	});
});

describe("media", () => {
	const media = (id: string, init?: RequestInit) =>
		api(`/api/projects/${doc.id}/media/${id}`, init);

	test("serves a project asset whole and by byte range", async () => {
		const size = readFileSync(CLIP).length;
		const whole = await media("clip");
		expect(whole.status).toBe(200);
		expect(whole.headers.get("content-type")).toBe("video/mp4");
		expect((await whole.arrayBuffer()).byteLength).toBe(size);
		const part = await media("clip", { headers: { range: "bytes=10-19" } });
		expect(part.status).toBe(206);
		expect(part.headers.get("content-range")).toBe(`bytes 10-19/${size}`);
		expect(new Uint8Array(await part.arrayBuffer())).toEqual(
			new Uint8Array(readFileSync(CLIP).subarray(10, 20)),
		);
		const tail = await media("clip", { headers: { range: "bytes=-4" } });
		expect(tail.headers.get("content-range")).toBe(
			`bytes ${size - 4}-${size - 1}/${size}`,
		);
		expect(
			(await media("clip", { headers: { range: `bytes=${size}-` } })).status,
		).toBe(416);
	});

	// 7179f4c72: a partial original keeps its declared media type and the same nosniff header as a full response.
	test("seeking in a project video preserves its declared type and returns the requested bytes", async () => {
		const source = readFileSync(CLIP);
		for (const length of [
			1,
			10,
			257,
			Math.floor(source.length / 3),
			source.length,
		]) {
			const lastStart = source.length - length;
			for (const start of new Set([0, Math.floor(lastStart / 2), lastStart])) {
				const end = start + length - 1;
				const range = `bytes=${start}-${end}`;
				const part = await media("clip", { headers: { range } });
				expect(part.status, range).toBe(206);
				expect(part.headers.get("accept-ranges"), range).toBe("bytes");
				expect(part.headers.get("content-type"), range).toBe("video/mp4");
				expect(part.headers.get("x-content-type-options"), range).toBe(
					"nosniff",
				);
				expect(part.headers.get("content-range"), range).toBe(
					`bytes ${start}-${end}/${source.length}`,
				);
				expect(part.headers.get("content-length"), range).toBe(String(length));
				expect(new Uint8Array(await part.arrayBuffer()), range).toEqual(
					new Uint8Array(source.subarray(start, end + 1)),
				);
			}
		}
	});

	test("media answers in a sandbox; only media types are inline", async () => {
		const res = await media("clip");
		expect(res.headers.get("content-security-policy")).toBe(
			"default-src 'none'; sandbox",
		);
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(res.headers.get("content-disposition")).toBeNull();
		await res.arrayBuffer();
		for (const [id, inline] of [
			["svg", false],
			["page", false],
			["png", true],
		] as const) {
			const r = await media(id);
			expect(r.status).toBe(200);
			expect(r.headers.get("content-security-policy")).toBe(
				"default-src 'none'; sandbox",
			);
			expect(r.headers.get("x-content-type-options")).toBe("nosniff");
			if (inline) {
				expect(r.headers.get("content-type")).toBe("image/png");
				expect(r.headers.get("content-disposition")).toBeNull();
			} else {
				expect(r.headers.get("content-type")).toBe("application/octet-stream");
				expect(r.headers.get("content-disposition")).toBe("attachment");
			}
			await r.arrayBuffer();
		}
	});

	test("unknown, fileless and missing assets are machine-readable 404s", async () => {
		for (const [id, code] of [
			["nope", "not_found"],
			["title", "media_unavailable"],
			["missing", "media_unavailable"],
		] as const) {
			const res = await media(id);
			expect(res.status).toBe(404);
			expect(
				((await res.json()) as { error: { code: string } }).error.code,
			).toBe(code);
		}
	});
});

describe("dry run with text_layout (a card's 미리보기, #1162)", () => {
	test("answers the document the batch would make and the table to draw it with; nothing is kept", async () => {
		const ask = (body: unknown) =>
			api(`/api/projects/${doc.id}/apply`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		const commands = [
			{
				type: "text.insert_combo",
				params: { combo_id: "combo.headline", at_us: 0 },
			},
		];
		const res = await ask({
			commands,
			label: "미리 보기",
			dry_run: true,
			text_layout: true,
		});
		expect(res.status).toBe(200);
		const r = (await res.json()) as {
			dry_run: boolean;
			revision: number;
			doc: VideoDocument;
			table: Record<string, unknown>;
			fonts: { family: string; weight: number; url: string }[];
		};
		expect(r.dry_run).toBe(true);
		expect(r.revision).toBe(0);
		// the clip's text and the combo's two texts are laid out
		expect(Object.keys(r.table).length).toBe(3);
		expect(r.fonts.length).toBeGreaterThan(0);
		const page = new Planner(r.doc, { text: tableLayouter(r.table as never) });
		expect(() => page.frame(0)).not.toThrow();
		// a plain dry run carries no table, and neither kept anything
		const plain = (await (
			await ask({ commands, label: "x", dry_run: true })
		).json()) as { table?: unknown; revision: number };
		expect(plain.table).toBeUndefined();
		expect(plain.revision).toBe(0);
	});
});

describe("text layout table", () => {
	test("plans every frame of the page's planner with the same blocks as HarfBuzz", async () => {
		const res = (await (
			await api(`/api/projects/${doc.id}/text-layout`)
		).json()) as {
			revision: number;
			table: Record<string, unknown>;
		};
		expect(res.revision).toBe(0);
		expect(Object.keys(res.table).length).toBe(1);
		const page = new Planner(doc, { text: tableLayouter(res.table as never) });
		const core = new Planner(doc, {
			text: fontLayouter(scanFonts(fontDirs(projectDir))).layouter,
		});
		for (let k = 0; k < core.frames; k++)
			expect(hashPlan(page.frame(k))).toBe(hashPlan(core.frame(k)));
	});
});

describe("online fonts (POST fonts/import, glossary 온라인 글꼴)", () => {
	const FONT_FILE = "https://fonts.gstatic.com/s/gowundodum/v1/regular.woff2";
	const woff2 = new Uint8Array(
		readFileSync(
			join(import.meta.dir, "fixtures/fonts/GowunDodumSubset.woff2"),
		),
	);
	const original = globalThis.fetch;
	const outside: string[] = [];
	beforeAll(() => {
		// the daemon runs in this process: requests to it go through, the catalogue's hosts are faked
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.startsWith(daemon.url)) return original(input, init);
			outside.push(url);
			if (url.startsWith("https://fonts.googleapis.com/css2"))
				return new Response(
					`@font-face { font-family: 'Gowun Dodum'; font-weight: 400; src: url(${FONT_FILE}) format('woff2'); }`,
					{ headers: { "content-type": "text/css" } },
				);
			if (url === FONT_FILE)
				return new Response(woff2, {
					headers: { "content-type": "font/woff2" },
				});
			return new Response("no", { status: 404 });
		}) as typeof fetch;
	});
	afterAll(() => {
		globalThis.fetch = original;
	});
	const post = (path: string, body: unknown) =>
		api(`/api/projects/${doc.id}/${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});

	// covers(command): online-font
	test("imports by catalogue id once, lists the family, and refuses bad requests with their codes", async () => {
		const first = await post("fonts/import", {
			source_id: "google-gowun-dodum",
			weight: 400,
		});
		expect(first.status).toBe(200);
		const a = (await first.json()) as {
			font: { family: string; weight: number; downloaded: boolean };
			families: string[];
		};
		expect(a.font).toEqual({
			source_id: "google-gowun-dodum",
			family: "Gowun Dodum",
			weight: 400,
			downloaded: true,
		} as never);
		expect(a.families).toEqual(["Gowun Dodum", "Pretendard"]);
		const again = (await (
			await post("fonts/import", {
				source_id: "google-gowun-dodum",
				weight: 400,
			})
		).json()) as { font: { downloaded: boolean } };
		expect(again.font.downloaded).toBe(false);
		expect(outside).toHaveLength(2);
		const codes = async (body: unknown) => {
			const res = await post("fonts/import", body);
			return [
				res.status,
				((await res.json()) as { error: { code: string } }).error.code,
			];
		};
		expect(await codes({ url: FONT_FILE, family: "X", weight: 400 })).toEqual([
			400,
			"bad_params",
		]);
		expect(await codes({ source_id: "nope", weight: 400 })).toEqual([
			404,
			"not_found",
		]);
		expect(
			await codes({ source_id: "google-gowun-dodum", weight: 700 }),
		).toEqual([400, "bad_params"]);
		expect(
			await codes({ source_id: "noonnu-pretendard", weight: 400 }),
		).toEqual([409, "font_exists"]);
		expect(outside).toHaveLength(2);
	});

	// covers(command): repeated-watermark
	test("a repeated text watermark in the imported font plans the same frames on the page (layout table) and in the export (HarfBuzz)", async () => {
		const res = await post("apply", {
			label: "글자 워터마크",
			commands: [
				{
					type: "text.set_content",
					params: { segment_id: "s-title", text: "안녕 Hello" },
				},
				{
					type: "text.set_style",
					params: {
						segment_id: "s-title",
						props: { font_family: "Gowun Dodum", font_weight: 400 },
					},
				},
				{
					type: "segment.set_repeat",
					params: {
						segment_id: "s-title",
						props: {
							repeat_mode: "grid",
							repeat_spacing: 96,
							repeat_angle: -32,
						},
					},
				},
			],
		});
		expect(res.status).toBe(200);
		const now = (await (await api(`/api/projects/${doc.id}`)).json()) as {
			doc: VideoDocument;
		};
		const layout = (await (
			await api(`/api/projects/${doc.id}/text-layout`)
		).json()) as {
			table: Record<string, unknown>;
			fonts: { family: string }[];
		};
		expect(layout.fonts.map((f) => f.family)).toContain("Gowun Dodum");
		const page = new Planner(now.doc, {
			text: tableLayouter(layout.table as never),
		});
		const exported = new Planner(now.doc, {
			text: fontLayouter(scanFonts(fontDirs(projectDir))).layouter,
		});
		const k = Math.ceil((600_000 * 30) / 1_000_000);
		const tiles = exported
			.frame(k)
			.ops.filter((op) => op.segment_id === "s-title" && op.kind === "text");
		expect(tiles.length).toBeGreaterThan(4);
		for (let f = 0; f < exported.frames; f++)
			expect(hashPlan(page.frame(f))).toBe(hashPlan(exported.frame(f)));
	});
});
