// A local stand-in for Openverse images, Wikimedia Commons, Pexels, Pixabay, NASA Images and Coverr (사진과 영상 검색
// tests). It answers with the fixtures in providers/visual-search/fixtures (Openverse, Wikimedia and NASA recorded
// 2026-11-16, with made-up people and works (#2611) and one NASA item given a copyright mark; Pexels, Pixabay and
// Coverr in the shape their API documentation shows), rewritten so every media address points back at this server, and
// serves a picture for an image path and a video for a video path (tests may hand in real files to probe). Every request is
// kept so a test can check what went out. Tests point providers at it with `FISHCUT_API_BASE_<ID>` and
// `FISHCUT_API_FAKE_ONLY=1`, so nothing reaches a real service.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FIXTURES = join(import.meta.dir, "..", "visual-search", "fixtures");
/** A small SVG standing in for Coverr's logo files (the real ones are read from Coverr's bucket). */
const LOGO_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 780 160"><rect width="780" height="160" fill="#7cc24a"/></svg>';
/** The stand-in logo; a person looking at the screen can point FISHCUT_FAKE_COVERR_LOGO_DIR at the real files to see them. */
function logoSvg(name: string): string {
	const dir = process.env.FISHCUT_FAKE_COVERR_LOGO_DIR;
	return dir ? readFileSync(join(dir, name), "utf8") : LOGO_SVG;
}
const MEDIA_HOSTS = [
	"https://upload.wikimedia.org",
	"https://thumb.wikimedia.org",
	"https://cdn.stocksnap.io",
	"https://images.metmuseum.org",
	"https://ids.si.edu",
	"https://images.pexels.com",
	"https://videos.pexels.com",
	"https://cdn.pixabay.com",
	"https://pixabay.com/get",
	"https://images-assets.nasa.gov",
	"https://storage.coverr.co",
];

export interface SeenVisualRequest {
	readonly method: string;
	readonly path: string;
	readonly query: URLSearchParams;
	readonly headers: Headers;
}

/** A 1 x 1 PNG (not decodable by every tool, enough where bytes are not probed). */
export const TINY_PNG = new Uint8Array(
	Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
		"base64",
	),
);

export function visualFixture(name: string): { [key: string]: unknown } {
	return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

export interface FakeVisualSearch {
	readonly base: string;
	readonly requests: SeenVisualRequest[];
	/** The bytes served for a picture path and for a video path. */
	files: { image: Uint8Array; video: Uint8Array };
	/** Answer every service call (not media) with this status until cleared. */
	fail: { status: number; headers?: Record<string, string> } | undefined;
	stop(): void;
}

const json = (text: string) =>
	new Response(text, { headers: { "content-type": "application/json" } });

export function startFakeVisualSearch(): FakeVisualSearch {
	const state: FakeVisualSearch = {
		base: "",
		requests: [],
		files: { image: TINY_PNG, video: new Uint8Array([0, 0, 0, 24]) },
		fail: undefined,
		stop: () => server.stop(true),
	};
	const local = (text: string) => {
		let out = text;
		for (const host of MEDIA_HOSTS)
			out = out.replaceAll(
				host,
				`${state.base}/media/${new URL(host).hostname}`,
			);
		return out;
	};
	const answer = (name: string) =>
		json(local(JSON.stringify(visualFixture(name))));
	const one = (
		name: string,
		list: string,
		match: (r: { [key: string]: unknown }) => boolean,
	) => {
		const all = visualFixture(name)[list] as { [key: string]: unknown }[];
		const hit = all.find(match);
		return hit
			? json(local(JSON.stringify(hit)))
			: json('{"error":"Not found"}');
	};
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			const url = new URL(req.url);
			state.requests.push({
				method: req.method,
				path: url.pathname,
				query: url.searchParams,
				headers: req.headers,
			});
			const thumb = /^\/v1\/images\/[0-9a-f-]{36}\/thumb\/$/.test(url.pathname);
			if (url.pathname.startsWith("/media/") || thumb) {
				const video = /\.(mp4|webm)$/i.test(url.pathname);
				const bytes = video ? state.files.video : state.files.image;
				return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
					headers: { "content-type": video ? "video/mp4" : "image/png" },
				});
			}
			const logo = /^\/coverr-public\/logos\/(logo-(?:white|dark)\.svg)$/.exec(
				url.pathname,
			);
			if (logo)
				return new Response(logoSvg(logo[1] as string), {
					headers: { "content-type": "image/svg+xml" },
				});
			if (state.fail)
				return new Response("{}", {
					status: state.fail.status,
					headers: state.fail.headers ?? {},
				});
			if (url.pathname === "/v1/images/")
				return answer("openverse-images-search.json");
			const ov = /^\/v1\/images\/([0-9a-f-]{36})\/$/.exec(url.pathname);
			if (ov) {
				const all = visualFixture("openverse-images-search.json").results as {
					id: string;
				}[];
				const hit = all.find((r) => r.id === ov[1]);
				return hit
					? json(local(JSON.stringify(hit)))
					: Response.json({ detail: "Not found." }, { status: 404 });
			}
			if (url.pathname === "/w/api.php") {
				const ids = url.searchParams.get("pageids");
				if (ids) {
					const pages = [
						...(
							visualFixture("wikimedia-photo-search.json").query as {
								pages: { pageid: number }[];
							}
						).pages,
						...(
							visualFixture("wikimedia-video-search.json").query as {
								pages: { pageid: number }[];
							}
						).pages,
					].filter((p) => String(p.pageid) === ids);
					return json(
						local(
							JSON.stringify({
								batchcomplete: true,
								query: {
									pages: pages.length
										? pages
										: [{ pageid: Number(ids), missing: true }],
								},
							}),
						),
					);
				}
				const search = url.searchParams.get("gsrsearch") ?? "";
				if (search.startsWith("nothing "))
					return json('{"batchcomplete":true}');
				return answer(
					search.endsWith("filetype:video")
						? "wikimedia-video-search.json"
						: "wikimedia-photo-search.json",
				);
			}
			if (url.pathname === "/v1/search")
				return answer("pexels-photo-search.json");
			if (url.pathname === "/videos/search")
				return answer("pexels-video-search.json");
			const pp = /^\/v1\/photos\/(\d+)$/.exec(url.pathname);
			if (pp)
				return one(
					"pexels-photo-search.json",
					"photos",
					(r) => String(r.id) === pp[1],
				);
			const pv = /^\/videos\/videos\/(\d+)$/.exec(url.pathname);
			if (pv)
				return one(
					"pexels-video-search.json",
					"videos",
					(r) => String(r.id) === pv[1],
				);
			if (url.pathname === "/api/" || url.pathname === "/api/videos/") {
				const name =
					url.pathname === "/api/videos/"
						? "pixabay-video-search.json"
						: "pixabay-image-search.json";
				const id = url.searchParams.get("id");
				if (!id) return answer(name);
				const all = visualFixture(name).hits as { id: number }[];
				return json(
					local(
						JSON.stringify({
							total: 1,
							totalHits: 1,
							hits: all.filter((h) => String(h.id) === id),
						}),
					),
				);
			}
			if (url.pathname === "/search") {
				const id = url.searchParams.get("nasa_id");
				if (!id)
					return answer(
						url.searchParams.get("media_type") === "video"
							? "nasa-video-search.json"
							: "nasa-image-search.json",
					);
				const items = ["nasa-image-search.json", "nasa-video-search.json"]
					.flatMap(
						(n) => (visualFixture(n).collection as { items: unknown[] }).items,
					)
					.filter(
						(it) =>
							(it as { data: { nasa_id: string }[] }).data[0]?.nasa_id === id,
					);
				return json(local(JSON.stringify({ collection: { items } })));
			}
			if (
				req.method === "PATCH" &&
				/^\/videos\/[A-Za-z0-9_-]+\/stats\/downloads$/.test(url.pathname)
			)
				return new Response(null, { status: 204 });
			if (url.pathname === "/videos") return answer("coverr-video-search.json");
			const cv = /^\/videos\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
			if (cv)
				return one("coverr-video-search.json", "hits", (r) => r.id === cv[1]);
			return new Response("not found", { status: 404 });
		},
	});
	(state as { base: string }).base = `http://127.0.0.1:${server.port}`;
	return state;
}
