// Online fonts into a project (glossary 온라인 글꼴, `POST fonts/import`, CLI `fonts import`). The request names a
// catalogue id and a weight; the URL comes from packages/core/library/font-sources.json, never from the client. The
// file lands in the project's `fonts/` as `<Family>-<Style>.(ttf|otf)`, unpacked from WOFF/WOFF2 (sfnt.ts), so the
// planner's HarfBuzz and the page's FontFace read the same plain file (fonts.ts). A second request for the same
// family and weight reads that file and downloads nothing.
import { join } from "node:path";
import {
	type FontSource,
	fontSource,
} from "@fishcut/core/library/font-sources";
import { atomicWriteFile } from "../storage.ts";
import { LIBRARY_FONTS, scanFonts } from "./fonts.ts";
import { toSfnt } from "./sfnt.ts";

export interface ImportedFont {
	source_id: string;
	family: string;
	weight: number;
	file: string;
	/** False when the project already had the file. */
	downloaded: boolean;
}

/** Why an import was refused; `code` is the API error code. */
export class FontImportError extends Error {
	constructor(
		readonly code: "unknown_font" | "bad_weight" | "font_exists" | "download",
		message: string,
	) {
		super(message);
	}
}

const downloadFailed = (message: string) =>
	new FontImportError("download", message);

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const HOSTS: Record<FontSource["provider"], ReadonlySet<string>> = {
	google: new Set(["fonts.googleapis.com", "fonts.gstatic.com"]),
	noonnu: new Set(["cdn.jsdelivr.net", "hangeul.pstatic.net"]),
};

/** The file style name of a weight; the names scanFonts reads back (fonts.ts STYLE_WEIGHTS). */
const STYLE_NAMES: Record<number, string> = {
	100: "Thin",
	200: "ExtraLight",
	300: "Light",
	400: "Regular",
	500: "Medium",
	600: "SemiBold",
	700: "Bold",
	800: "ExtraBold",
	900: "Black",
};

/** The css2 request of one Google Fonts family at one weight. */
export function googleCssUrl(family: string, weight: number): string {
	return `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replaceAll("%20", "+")}:wght@${weight}`;
}

/** GET with redirects followed by hand, so every hop is checked against the provider's hosts before it is requested. */
async function fetchAllowed(
	url: string,
	hosts: ReadonlySet<string>,
): Promise<Response> {
	let at = new URL(url);
	for (let hop = 0; ; hop++) {
		if (at.protocol !== "https:" || !hosts.has(at.hostname.toLowerCase()))
			throw downloadFailed(
				`font URL ${at.href} is outside the provider's hosts`,
			);
		const response = await fetch(at, { redirect: "manual" });
		if (response.status < 300 || response.status >= 400) {
			if (!response.ok)
				throw downloadFailed(
					`font download failed: ${response.status} ${at.href}`,
				);
			return response;
		}
		const location = response.headers.get("location");
		if (!location || hop >= MAX_REDIRECTS)
			throw downloadFailed(
				`font download redirected too often or without a location: ${at.href}`,
			);
		at = new URL(location, at);
	}
}

/** The one `@font-face` file of the weight in a css2 answer; more than one block (unicode-range parts) is refused. */
export function cssFontUrl(css: string, weight: number): string {
	const blocks = [...css.matchAll(/@font-face\s*\{([^}]*)\}/gi)]
		.map((m) => m[1] as string)
		.filter((b) =>
			new RegExp(`font-weight\\s*:\\s*${weight}\\s*;`, "i").test(b),
		);
	if (blocks.length !== 1)
		throw downloadFailed(
			blocks.length === 0
				? `the stylesheet has no font for weight ${weight}`
				: `the stylesheet splits weight ${weight} into ${blocks.length} parts`,
		);
	const url = /url\(\s*['"]?(https:\/\/[^)'"\s]+)['"]?\s*\)/i.exec(
		blocks[0] as string,
	)?.[1];
	if (!url)
		throw downloadFailed(
			`the stylesheet has no https file for weight ${weight}`,
		);
	return url;
}

async function readCapped(response: Response): Promise<Uint8Array> {
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > MAX_BYTES)
		throw downloadFailed(`font file is over ${MAX_BYTES} bytes`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength > MAX_BYTES)
		throw downloadFailed(`font file is over ${MAX_BYTES} bytes`);
	return bytes;
}

/**
 * Puts catalogue font `sourceId` at `weight` into the project's `fonts/`. The weight must be one the catalogue lists
 * for the font (multiples of 100); a family the library already has (Pretendard) is refused, since the project file
 * would take its place in every text of the project.
 */
export async function importFont(
	projectDir: string,
	sourceId: string,
	weight: number,
): Promise<ImportedFont> {
	const source = fontSource(sourceId);
	if (!source)
		throw new FontImportError("unknown_font", `no online font "${sourceId}"`);
	if (!source.weights.includes(weight))
		throw new FontImportError(
			"bad_weight",
			`${source.name} has weights ${source.weights.join(", ")}, not ${weight}`,
		);
	if (scanFonts([LIBRARY_FONTS]).some((f) => f.family === source.family))
		throw new FontImportError(
			"font_exists",
			`${source.family} is a library font; it is used without importing`,
		);
	const dir = join(projectDir, "fonts");
	const cached = scanFonts([dir]).find(
		(f) => f.family === source.family && f.weight === weight,
	);
	if (cached)
		return {
			source_id: source.id,
			family: source.family,
			weight,
			file: cached.file,
			downloaded: false,
		};
	const hosts = HOSTS[source.provider];
	let fileUrl = source.file;
	if (source.provider === "google") {
		const css = await fetchAllowed(googleCssUrl(source.family, weight), hosts);
		fileUrl = cssFontUrl(await css.text(), weight);
	}
	if (!fileUrl)
		throw new FontImportError("unknown_font", `${source.id} has no file`);
	const bytes = await readCapped(await fetchAllowed(fileUrl, hosts));
	let sfnt: Awaited<ReturnType<typeof toSfnt>>;
	try {
		sfnt = await toSfnt(bytes);
	} catch (error) {
		throw downloadFailed(
			error instanceof Error ? error.message : String(error),
		);
	}
	const file = join(
		dir,
		`${source.family}-${STYLE_NAMES[weight]}.${sfnt.extension}`,
	);
	atomicWriteFile(file, sfnt.data);
	return {
		source_id: source.id,
		family: source.family,
		weight,
		file,
		downloaded: true,
	};
}
