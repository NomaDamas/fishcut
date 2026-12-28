// A new 조각 in a CapCut draft, as core commands (#1370): every `capcut ... add` and `capcut insert` sends
// `segment.insert` with a new asset whose CapCut fields are a seed (packages/core/capcut/new-entries.ts). The editor's
// own rules place it (a busy overlay track gets a new track above it, a main track with the magnet on makes room by
// pushing what follows, an overlap on a sound track is refused), and the codec writer makes the CapCut entries.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { basename } from "node:path";
import {
	floorToFrameGrid,
	shiftText,
	snapToFrameGrid,
} from "@fishcut/core/capcut/frame-grid";
import { derivedId } from "@fishcut/core/capcut/ids";
import {
	draftTrackType,
	type NewEntrySeed,
	newEntryProps,
	seedFields,
	TEMPLATE_NEW_VERSION,
} from "@fishcut/core/capcut/new-entries";
import { type SeedForOptions, seedFor } from "@fishcut/core/capcut/seed-for";
import type { FontLookup } from "@fishcut/core/capcut/text";
import {
	type Asset,
	allTracks,
	assetIdsOf,
	type Locator,
	type VideoDocument,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { capcutFailure, failure } from "../client.ts";
import { draftIdOf, findTrack } from "./engine.ts";

/** CapCut's track type for each kind of new entry. */
const TRACK_TYPE = {
	video: "video",
	photo: "video",
	audio: "audio",
	text: "text",
	subtitle: "text",
	sticker: "sticker",
	filter: "filter",
	video_effect: "effect",
} as const;

const CORE_KIND = {
	video: "video",
	photo: "image",
	audio: "audio",
	text: "text",
	subtitle: "text",
	sticker: "image",
	filter: "adjustment",
	video_effect: "capcut",
} as const;

/**
 * A file locator for the core document. The file is not copied into a project: the document needs a locator with a
 * hash, and this is a digest of path, size and modification time (the same rule as the draft import, engine.ts).
 */
export function fileLocator(file: string): Locator {
	const st = statSync(file);
	const sha256 = createHash("sha256")
		.update(`${file}\0${st.size}\0${st.mtimeMs}`)
		.digest("hex");
	const safe = basename(file).replace(/[^A-Za-z0-9._-]/g, "_");
	return {
		root: "project",
		path: `media/${sha256.slice(0, 16)}-${safe}`,
		sha256,
		bytes: st.size,
	};
}

/**
 * The seed of a file, a picture sticker or a text the CLI adds: the codec's one builder (`seedFor` over
 * `seedFromAsset`, the same the daemon gives the screen's new 조각), with what only the CLI knows as its options (the
 * path the draft names the file by, CapCut's audio type, a text's CapCut size, colour and font, a sticker).
 */
export function seedOfNew(
	command: string,
	asset: Pick<Asset, "kind" | "props"> &
		Partial<Pick<Asset, "name" | "source">>,
	options: SeedForOptions,
): NewEntrySeed {
	const made = seedFor({ id: "new", ...asset } as Asset, options);
	if (made === undefined || "refused" in made)
		throw capcutFailure(
			"bad_request",
			`capcut ${command}: ${made?.refused ?? "the asset already has CapCut fields"}`,
		);
	return made;
}

export interface AddSpec {
	readonly seed: NewEntrySeed;
	/** The command, for messages. */
	readonly name: string;
	/** What makes the ids repeatable: the same draft and seed give the same ids. */
	readonly idSeed: string;
	/** Asset ids already present in the draft but absent from the core document. */
	readonly reservedIds?: ReadonlySet<string>;
	readonly atUs: number;
	/** Length on the timeline (default: the source range, else the asset's length). */
	readonly durationUs?: number;
	/** Part of the file that plays (timed kinds). */
	readonly source?: { readonly in_us: number; readonly out_us: number };
	/** The file's own length: a length moved onto the frame grid does not play past it. */
	readonly sourceLimitUs?: number;
	/** `new` (default) or a track ref (`capcut show`): an id, its first 8+ characters, or @N. */
	readonly track?: string | undefined;
	/** Position of a text or sticker, CapCut units (half canvas sizes, up positive). */
	readonly at?: { readonly x: number; readonly y: number };
	/** A measured alpha channel belongs to the Fishcut asset; CapCut's photo entry has no such field. */
	readonly hasAlpha?: boolean | undefined;
	/** The file the asset plays (video, photo, audio, sticker). */
	readonly file?: string;
	/** Picture size of a sticker image. */
	readonly image?: { readonly width: number; readonly height: number };
	/** Extra props of the new 조각 (over the ones read from its shape). */
	readonly props?: { readonly [k: string]: Json };
	/**
	 * The font finder of the writer that will write the draft (`capcut write` has one, the draft edit path does not), so a
	 * new text holds the family, weight and line height that writer reads from the font file.
	 */
	readonly fonts?: FontLookup;
}

/** What the explicit `--track` refuses: the 조각 would sit on top of one that is already there. */
function refuseOverlap(
	spec: AddSpec,
	ref: string,
	track: VideoDocument["tracks"][number],
	atUs: number,
	durationUs: number,
): void {
	// a magnet main track makes room by pushing what follows, so nothing overlaps there
	if (track.main?.magnet) return;
	for (const s of track.segments) {
		const overlap =
			Math.min(atUs + durationUs, s.at_us + s.duration_us) -
			Math.max(atUs, s.at_us);
		if (overlap > 0)
			throw failure(
				"conflict",
				`capcut ${spec.name}: --track ${ref} has the 조각 ${s.id} from ${s.at_us} us to ${s.at_us + s.duration_us} us, and the new 조각 (${atUs} us to ${atUs + durationUs} us) overlaps it by ${overlap} us (${shiftText(overlap).replace(/^\+/, "")}). Give a time after ${s.at_us + s.duration_us} us, or --track new for a track of its own`,
				{ next: ["capcut", "show"] },
			);
	}
}

export interface AddPlan {
	readonly commands: { type: string; params: { [k: string]: Json } }[];
	/** The id the new 조각 has in the draft. */
	readonly segmentId: string;
	readonly warnings: string[];
}

/** The core commands that put one new 조각 (and its asset) into the document. */
export function addCommands(doc: VideoDocument, spec: AddSpec): AddPlan {
	const draftId = typeof doc.capcut?.id === "string" ? doc.capcut.id : "";
	const ids = {
		asset: derivedId(`${spec.name}-asset`, draftId, spec.idSeed),
		segment: derivedId(`${spec.name}-segment`, draftId, spec.idSeed),
		track: derivedId(`${spec.name}-track`, draftId, spec.idSeed),
	};
	// an asset only counts when a 조각 plays it: deleting a 조각 leaves its file in the media pool, and adding the same
	// file at the same place again must not read as a duplicate
	const playing = assetIdsOf(allTracks(doc));
	const pooled = doc.assets.some(
		(a) => a.id === ids.asset && !playing.has(a.id),
	);
	const taken = new Set<string>([
		...doc.assets.filter((a) => playing.has(a.id)).map((a) => a.id),
		...doc.tracks.flatMap((t) => [
			t.id,
			draftIdOf(doc, t.id, "track"),
			...t.segments.flatMap((s) => [s.id, draftIdOf(doc, s.id, "seg")]),
		]),
	]);
	for (const id of Object.values(ids))
		if (taken.has(id) || spec.reservedIds?.has(id.toLowerCase()))
			throw failure(
				"bad_request",
				`capcut ${spec.name}: this is already in the draft at this place (id ${id} exists); use a different --at or a different range`,
				{ next: ["capcut", "show"] },
			);
	// a text or sticker gets its track_render_index, and the 조각 its timing, from the batch (draft-batch.ts)
	const seed = spec.seed;
	const trackType = TRACK_TYPE[seed.entry];
	const kind = CORE_KIND[seed.entry];
	// the times go onto the draft's frame grid, as CapCut keeps them (frame-grid.ts); a sound is not held to it
	const warnings: string[] = [];
	const fps = doc.canvas.fps;
	let atUs = spec.atUs;
	let durationUs = spec.durationUs;
	let source = spec.source;
	if (trackType !== "audio") {
		const fpsText = `${Number((fps.num / fps.den).toFixed(3))} fps`;
		atUs = snapToFrameGrid(spec.atUs, fps);
		if (atUs !== spec.atUs)
			warnings.push(
				`the start ${spec.atUs} us is not on the ${fpsText} frame grid: written at ${atUs} us (${shiftText(atUs - spec.atUs)})`,
			);
		if (spec.durationUs !== undefined) {
			let grid = Math.max(
				snapToFrameGrid(spec.durationUs, fps),
				snapToFrameGrid(1e6 / (fps.num / fps.den), fps),
			);
			// a played part of a file keeps its speed (1x): its end follows the length, and stays inside the file
			if (
				spec.source !== undefined &&
				spec.sourceLimitUs !== undefined &&
				spec.source.in_us + grid > spec.sourceLimitUs
			)
				grid = Math.max(
					1,
					floorToFrameGrid(spec.sourceLimitUs - spec.source.in_us, fps),
				);
			if (grid !== spec.durationUs) {
				durationUs = grid;
				warnings.push(
					`the length ${spec.durationUs} us is not on the ${fpsText} frame grid: written as ${grid} us (${shiftText(grid - spec.durationUs)})`,
				);
				if (spec.source !== undefined) {
					source = {
						in_us: spec.source.in_us,
						out_us: spec.source.in_us + grid,
					};
					warnings.push(
						`the played part of the file ends at ${source.out_us} us instead of ${spec.source.out_us} us, so the speed stays 1x`,
					);
				}
			}
		}
	}
	const props = newEntryProps(
		seed,
		doc.canvas,
		spec.at,
		spec.image,
		spec.fonts,
	);
	const asset: { [k: string]: Json } = {
		id: ids.asset,
		kind,
		props: spec.hasAlpha ? { ...props.asset, has_alpha: true } : props.asset,
		capcut: seedFields(seed),
		...("name" in seed && seed.name ? { name: seed.name } : {}),
		...(spec.file !== undefined
			? { source: fileLocator(spec.file) as unknown as Json }
			: {}),
	};
	const insert: { [k: string]: Json } = {
		asset,
		at_us: atUs,
		...(durationUs !== undefined ? { duration_us: durationUs } : {}),
		...(source !== undefined ? { source: { ...source } } : {}),
		props: { ...props.segment, ...spec.props },
		kind,
		id: ids.segment,
	};
	const commands: AddPlan["commands"] = [];
	// the pooled one goes, so the new 조각 gets an asset made from this seed
	if (pooled)
		commands.push({ type: "asset.delete", params: { asset_id: ids.asset } });
	const ref = spec.track ?? "new";
	if (ref === "new") {
		if (trackType === "audio") {
			// a new sound track at the end, as CapCut adds one
			commands.push({
				type: "track.add",
				params: { type: "audio", id: ids.track },
			});
			insert.to = ids.track;
		} else {
			insert.to = "new_overlay";
			insert.new_track_id = ids.track;
		}
	} else {
		const track = findTrack(doc, ref);
		// an imported track says it; one made earlier in this history says it through its 조각's seed
		const type = draftTrackType(doc, track);
		if (type !== trackType)
			throw failure(
				"bad_request",
				`capcut ${spec.name}: --track ${ref} is not a ${trackType} track of this draft (use new, or an id from capcut show)`,
				{ next: ["capcut", "show"] },
			);
		// a track named by id takes the 조각 or refuses; only `new` (or no --track) makes a track of its own
		refuseOverlap(
			spec,
			ref,
			track,
			atUs,
			durationUs ?? (source ? source.out_us - source.in_us : 0),
		);
		insert.to = track.id;
		// a busy overlay track: the editor puts the 조각 on a new track right above it, made with this id
		insert.new_track_id = ids.track;
	}
	commands.push({ type: "segment.insert", params: insert });
	const version =
		typeof doc.capcut?.new_version === "string" ? doc.capcut.new_version : "";
	if (version !== TEMPLATE_NEW_VERSION && version !== "187.0.0")
		warnings.push(
			`the draft is new_version ${version || "(none)"}; the new 조각 has the shape of 187.0.0-${TEMPLATE_NEW_VERSION} (CapCut 9.7-9.8)`,
		);
	return { commands, segmentId: ids.segment, warnings };
}
