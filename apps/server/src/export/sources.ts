// Which files an export reads: the pictures visible segments show and the sounds unmuted segments play. Pure
// (no processes), so the daemon checks a request with it before a worker starts.
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isCapCutPhoto } from "@fishcut/core/capcut/photo-source";
import {
	type Asset,
	backdropAssetId,
	type VideoDocument,
} from "@fishcut/core/document";
import { expandCompounds, sounds } from "@fishcut/core/planner";
import { apiError } from "../errors.ts";
import type { PageSource } from "./page/page.ts";

export interface ExportSources {
	/** Video and image assets a visible segment draws. */
	visual: Record<string, PageSource>;
	/** Assets an unmuted segment plays: id -> file. */
	audio: Record<string, string>;
}

export class SourceError extends Error {
	constructor(
		readonly code: "source_unresolved" | "source_missing",
		message: string,
	) {
		super(message);
	}
}

/** `read()`, with a SourceError turned into the 422 a job refuses with (its code and message in the body). */
export function refusingSources<T>(read: () => T): T {
	try {
		return read();
	} catch (error) {
		if (error instanceof SourceError)
			throw apiError(422, error.code, error.message);
		throw error;
	}
}

/** A `project:` locator as an absolute path inside the project folder. Other roots are not resolvable yet. */
export function projectFile(projectDir: string, m: Asset): string {
	const src = m.source;
	if (!src)
		throw new SourceError("source_unresolved", `asset ${m.id} has no source`);
	if (src.root !== "project")
		throw new SourceError(
			"source_unresolved",
			`asset ${m.id} is under root "${src.root}"; export reads project files only`,
		);
	const file = resolve(projectDir, src.path);
	const rel = relative(projectDir, file);
	if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel))
		throw new SourceError(
			"source_unresolved",
			`asset ${m.id} points outside the project (${src.path})`,
		);
	if (!existsSync(file))
		throw new SourceError(
			"source_missing",
			`${src.path} (asset ${m.id}) is missing in the project`,
		);
	return file;
}

export function exportSources(
	doc: VideoDocument,
	fileOf: (m: Asset) => string,
	options: {
		readonly video?: boolean;
	} = {},
): ExportSources {
	const assets = new Map(doc.assets.map((m) => [m.id, m]));
	const out: ExportSources = { visual: {}, audio: {} };
	const addVisual = (asset: Asset, kind: PageSource["kind"]) => {
		if (Object.hasOwn(out.visual, asset.id)) return;
		out.visual[asset.id] = {
			file: fileOf(asset),
			kind,
			alpha: asset.props.has_alpha === true,
			...(isCapCutPhoto(asset) ? { preserveBt709PngCodes: true } : {}),
		};
	};
	// a 복합 조각's inner 조각 draw and sound too (packages/core/planner/compound.ts)
	for (const track of expandCompounds(doc).tracks)
		for (const s of track.segments) {
			if (s.disabled) continue;
			const m = assets.get(s.asset_id);
			if (!m) continue;
			if (
				options.video !== false &&
				track.type === "visual" &&
				!track.hidden &&
				(m.kind === "video" || m.kind === "image")
			) {
				addVisual(m, m.kind);
				if (s.props.backdrop === "image") {
					const id = backdropAssetId(s.props);
					const backdrop = id === undefined ? undefined : assets.get(id);
					if (backdrop?.kind === "image") addVisual(backdrop, "image");
				}
			}
			if (
				!track.muted &&
				sounds(m) &&
				m.source &&
				!Object.hasOwn(out.audio, m.id)
			)
				out.audio[m.id] = fileOf(m);
		}
	return out;
}
