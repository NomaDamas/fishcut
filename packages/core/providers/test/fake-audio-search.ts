// A local stand-in for Openverse and Freesound and Coverr music (소리 검색 tests). It answers with the fixtures in
// providers/audio/fixtures (recorded, with made-up authors, #2611), rewritten so every media address points back at
// this server, and serves a short WAV for any media path. Every request is kept (method, path, query, headers, body) so a test can check what went out.
// Tests point a provider at it with `FISHCUT_API_BASE_OPENVERSE` / `FISHCUT_API_BASE_FREESOUND` / `FISHCUT_API_BASE_COVERR_AUDIO` and
// `FISHCUT_API_FAKE_ONLY=1`, so nothing reaches a real service.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FIXTURES = join(import.meta.dir, "..", "audio", "fixtures");
const MEDIA_HOSTS = [
	"https://cdn.freesound.org",
	"https://upload.wikimedia.org",
	"https://storage.coverr.co",
];
/** A small SVG standing in for Coverr's logo files (the real ones are read from Coverr's bucket). */
const LOGO_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 780 160"><rect width="780" height="160" fill="#7cc24a"/></svg>';

/** The stand-in logo; a person looking at the screen can point FISHCUT_FAKE_COVERR_LOGO_DIR at the real files to see them. */
function logoSvg(name: string): string {
	const dir = process.env.FISHCUT_FAKE_COVERR_LOGO_DIR;
	return dir ? readFileSync(join(dir, name), "utf8") : LOGO_SVG;
}

export interface SeenRequest {
	readonly method: string;
	readonly path: string;
	readonly query: URLSearchParams;
	readonly headers: Headers;
	readonly body: string;
}

/** A 0.5 s, 8 kHz mono 16-bit sine WAV. */
export function toneWav(seconds = 0.5): Uint8Array {
	const rate = 8000;
	const n = Math.round(rate * seconds);
	const buf = Buffer.alloc(44 + n * 2);
	buf.write("RIFF", 0);
	buf.writeUInt32LE(36 + n * 2, 4);
	buf.write("WAVEfmt ", 8);
	buf.writeUInt32LE(16, 16);
	buf.writeUInt16LE(1, 20);
	buf.writeUInt16LE(1, 22);
	buf.writeUInt32LE(rate, 24);
	buf.writeUInt32LE(rate * 2, 28);
	buf.writeUInt16LE(2, 32);
	buf.writeUInt16LE(16, 34);
	buf.write("data", 36);
	buf.writeUInt32LE(n * 2, 40);
	for (let i = 0; i < n; i++)
		buf.writeInt16LE(
			Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000),
			44 + i * 2,
		);
	return new Uint8Array(buf);
}

export function fixture(name: string): { [key: string]: unknown } {
	return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

interface Refusal {
	status: number;
	headers?: Record<string, string>;
	times?: number;
}

/** The refusal a call meets now, counting it; undefined when there is none (left). */
function refused(refusal: Refusal | undefined): Response | undefined {
	if (!refusal) return undefined;
	if (refusal.times !== undefined) {
		if (refusal.times <= 0) return undefined;
		refusal.times -= 1;
	}
	return new Response("{}", {
		status: refusal.status,
		headers: refusal.headers ?? {},
	});
}

export interface FakeAudioSearch {
	readonly base: string;
	readonly requests: SeenRequest[];
	/** Extra raw results appended to the next Openverse or Freesound answers (license edge cases). */
	extra: { openverse: unknown[]; freesound: unknown[] };
	/** Answer every service call (not media) with this status until cleared, or only the next `times` calls. */
	fail: Refusal | undefined;
	/** The same for the media requests: the file host limits calls on its own. */
	mediaFail: Refusal | undefined;
	/** The sound every media address serves (the 0.5 s tone unless a test sets a longer one). */
	wav: Uint8Array;
	stop(): void;
}

export function startFakeAudioSearch(): FakeAudioSearch {
	const state: FakeAudioSearch = {
		base: "",
		requests: [],
		extra: { openverse: [], freesound: [] },
		fail: undefined,
		mediaFail: undefined,
		wav: toneWav(),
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
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const url = new URL(req.url);
			state.requests.push({
				method: req.method,
				path: url.pathname,
				query: url.searchParams,
				headers: req.headers,
				body: req.method === "POST" ? await req.text() : "",
			});
			if (url.pathname.startsWith("/media/"))
				return (
					refused(state.mediaFail) ??
					new Response(new Blob([state.wav as Uint8Array<ArrayBuffer>]), {
						headers: { "content-type": "audio/wav" },
					})
				);
			const logo = /^\/coverr-public\/logos\/(logo-(?:white|dark)\.svg)$/.exec(
				url.pathname,
			);
			if (logo)
				return new Response(logoSvg(logo[1] as string), {
					headers: { "content-type": "image/svg+xml" },
				});
			const no = refused(state.fail);
			if (no) return no;
			if (req.method === "POST" && url.pathname === "/v1/auth_tokens/token/")
				return Response.json({
					access_token: "test-ov-token",
					token_type: "Bearer",
					expires_in: 36000,
					scope: "read write",
				});
			if (req.method === "GET" && url.pathname === "/v1/audio/") {
				const name = url.searchParams.get("length")?.includes("medium")
					? "openverse-audio-search-bgm.json"
					: "openverse-audio-search.json";
				const body = fixture(name) as { results: unknown[] };
				body.results = [...body.results, ...state.extra.openverse];
				return new Response(local(JSON.stringify(body)), {
					headers: { "content-type": "application/json" },
				});
			}
			const one = /^\/v1\/audio\/([0-9a-f-]{36})\/$/.exec(url.pathname);
			if (req.method === "GET" && one) {
				const all = [
					...(fixture("openverse-audio-search.json").results as {
						id: string;
					}[]),
					...(fixture("openverse-audio-search-bgm.json").results as {
						id: string;
					}[]),
				];
				const hit = all.find((r) => r.id === one[1]);
				return hit
					? new Response(local(JSON.stringify(hit)), {
							headers: { "content-type": "application/json" },
						})
					: Response.json({ detail: "Not found." }, { status: 404 });
			}
			const sound = /^\/apiv2\/sounds\/(\d+)\/$/.exec(url.pathname);
			if (req.method === "GET" && sound) {
				const hit = (
					fixture("freesound-search.json").results as { id: number }[]
				).find((r) => String(r.id) === sound[1]);
				return hit
					? new Response(local(JSON.stringify(hit)), {
							headers: { "content-type": "application/json" },
						})
					: Response.json({ detail: "Not found." }, { status: 404 });
			}
			if (req.method === "GET" && url.pathname === "/apiv2/search/") {
				const body = fixture("freesound-search.json") as { results: unknown[] };
				body.results = [...body.results, ...state.extra.freesound];
				return new Response(local(JSON.stringify(body)), {
					headers: { "content-type": "application/json" },
				});
			}
			if (req.method === "GET" && url.pathname === "/audios")
				return new Response(
					local(JSON.stringify(fixture("coverr-audio-search.json"))),
					{
						headers: { "content-type": "application/json" },
					},
				);
			const track = /^\/audios\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
			if (req.method === "GET" && track) {
				const hit = (
					fixture("coverr-audio-search.json").hits as { id: string }[]
				).find((r) => r.id === track[1]);
				return hit
					? new Response(local(JSON.stringify(hit)), {
							headers: { "content-type": "application/json" },
						})
					: Response.json(
							{ message: "ObjectID does not exist" },
							{ status: 404 },
						);
			}
			return new Response("not found", { status: 404 });
		},
	});
	(state as { base: string }).base = `http://127.0.0.1:${server.port}`;
	return state;
}
