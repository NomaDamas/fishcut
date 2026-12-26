// Files the web app reads from the daemon, all on the same port and behind the same token or window session:
//   the built web app (apps/web/dist) at `/` with its hashed bundle files, the fonts the planner lays text out with, and a
//   project's asset files. Byte ranges are honoured, because <video> seeks with Range requests.
import { existsSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { DISCOVERY_THUMBNAIL_ORIGINS } from "@fishcut/core/discovery";
import { apiError, notFound } from "./errors.ts";

/** Content types of the files the daemon hands out. Anything else is application/octet-stream. */
const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".map": "application/json",
	".webmanifest": "application/manifest+json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".bmp": "image/bmp",
	".avif": "image/avif",
	".otf": "font/otf",
	".ttf": "font/ttf",
	".woff2": "font/woff2",
	".mp4": "video/mp4",
	".m4v": "video/mp4",
	".mov": "video/quicktime",
	".webm": "video/webm",
	".wav": "audio/wav",
	".mp3": "audio/mpeg",
	".m4a": "audio/mp4",
	".aac": "audio/aac",
	".ogg": "audio/ogg",
	".flac": "audio/flac",
};

export function contentType(path: string): string {
	return TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** `base/rel` when it stays inside `base` (no `..` escape, no absolute path), else undefined. */
export function inside(base: string, rel: string): string | undefined {
	const full = resolve(base, rel);
	const back = relative(resolve(base), full);
	if (back === "" || back.startsWith("..") || back.startsWith(sep))
		return undefined;
	return full;
}

/**
 * Types a user file may be served as inline: media and fonts, which a browser never runs as a document. SVG,
 * HTML, XML and anything unknown can carry script; on the editor's origin that script would hold the window
 * session, so those are only ever handed out as downloads.
 */
export function inlineSafe(type: string): boolean {
	return (
		/^(video|audio|font)\//.test(type) ||
		/^image\/(png|jpeg|webp|gif|bmp|avif)$/.test(type)
	);
}

/** The sandbox every non-app file answers with: no script, no plugins, no frames, even if opened directly. */
export const FILE_CSP = "default-src 'none'; sandbox";

export interface FileOptions {
	/** cache-control; the web app's hashed bundle files may be cached, project assets and index.html may not. */
	cache?: string;
	/**
	 * `user` (default): a project asset or a font. Answers with FILE_CSP, and types outside `inlineSafe` go
	 * out as `application/octet-stream` attachments. `app`: the daemon's own built web app, served as is.
	 */
	kind?: "user" | "app";
}

/** The file as a response, with `Range: bytes=a-b` support (one range). */
export function fileResponse(
	req: Request,
	path: string,
	options: FileOptions = {},
): Response {
	const file = Bun.file(path);
	const size = statSync(path).size;
	const type = contentType(path);
	const user = (options.kind ?? "user") === "user";
	const inline = !user || inlineSafe(type);
	const headers: Record<string, string> = {
		"content-type": inline ? type : "application/octet-stream",
		"accept-ranges": "bytes",
		"cache-control": options.cache ?? "no-store",
		"x-content-type-options": "nosniff",
		...(user ? { "content-security-policy": FILE_CSP } : {}),
		...(inline ? {} : { "content-disposition": "attachment" }),
	};
	const range = req.headers.get("range");
	const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
	if (m && (m[1] !== "" || m[2] !== "")) {
		let start: number;
		let end: number;
		if (m[1] === "") {
			// suffix range: the last N bytes
			start = Math.max(0, size - Number(m[2]));
			end = size - 1;
		} else {
			start = Number(m[1]);
			end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
		}
		if (start > end || start >= size)
			return new Response(null, {
				status: 416,
				headers: { ...headers, "content-range": `bytes */${size}` },
			});
		return new Response(file.slice(start, end + 1), {
			status: 206,
			headers: {
				...headers,
				"content-range": `bytes ${start}-${end}/${size}`,
				"content-length": String(end - start + 1),
			},
		});
	}
	return new Response(file, {
		headers: { ...headers, "content-length": String(size) },
	});
}

/**
 * The page's own rules: scripts, styles and fetches only from this daemon; media and images also from blob:
 * (decoded frames), and reference thumbnails only from the canonical CDN allowlist; no framing by other pages.
 */
const APP_CSP = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	`img-src 'self' data: blob: ${DISCOVERY_THUMBNAIL_ORIGINS.join(" ")}`,
	"media-src 'self' blob:",
	"font-src 'self' data: blob:",
	"connect-src 'self'",
	"worker-src 'self' blob:",
	"frame-ancestors 'none'",
	"base-uri 'none'",
	"form-action 'self'",
].join("; ");

/**
 * The built web app. `/` and every extension-less path (client routes) answer index.html; other paths are files
 * under the build folder. A missing build is a 503 that names the build command.
 */
export function webResponse(req: Request, dir: string): Response {
	const index = join(dir, "index.html");
	if (!existsSync(index))
		throw apiError(
			503,
			"web_not_built",
			`the web app is not built (no ${index}); run: bun apps/web/build.ts`,
		);
	const path = decodeURIComponent(new URL(req.url).pathname);
	if (path === "/" || extname(path) === "") {
		const res = fileResponse(req, index, { kind: "app" });
		res.headers.set("content-security-policy", APP_CSP);
		res.headers.set("referrer-policy", "no-referrer");
		return res;
	}
	const file = inside(dir, `.${path}`);
	if (!file || !existsSync(file) || !statSync(file).isFile())
		throw notFound(`no file ${path} in the web app`);
	// bun build names chunks by content hash, so they may be cached; everything else is re-read.
	const hashed = /-[a-z0-9]{8,}\.[a-z0-9]+$/i.test(path);
	return fileResponse(req, file, {
		kind: "app",
		cache: hashed ? "public, max-age=31536000, immutable" : "no-store",
	});
}
