// `capcut transition set` copies or removes a CapCut transition on the left segment of a cut. The core keeps the raw
// The transition-list object in the segment's CapCut fields. Fishcut does not draw the transition yet, so the command
// is useful for editing a draft that CapCut will open and render while keeping that boundary explicit.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	CAPCUT_DRAFT_LISTS_KEY,
	CAPCUT_EXTRA_REFS_KEY,
} from "@fishcut/core/capcut/draft-entries";
import {
	DraftReadError,
	readDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import { derivedId } from "@fishcut/core/capcut/ids";
import { asObj, type Obj } from "@fishcut/core/capcut/mapping";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { capcutFailure } from "../client.ts";
import {
	applyEdit,
	type EditFlags,
	type EditResult,
	findSegment,
	userPath,
} from "./engine.ts";
import { parseOnOff, parseTime } from "./units.ts";

interface TransitionArgs {
	readonly segment?: readonly string[] | undefined;
	readonly resource?: string | undefined;
	readonly donor?: string | undefined;
	readonly duration?: string | undefined;
	readonly name?: string | undefined;
	readonly overlap?: string | undefined;
	readonly off?: boolean | undefined;
}

function failUsage(message: string): never {
	throw capcutFailure("usage", `capcut transition set: ${message}`);
}

function failEdit(
	code: "not_found" | "bad_request" | "needs_mapping",
	message: string,
): never {
	throw capcutFailure(`${code}`, `capcut transition set: ${message}`);
}

function resourceOf(entry: Obj): string | undefined {
	const resource = entry.resource_id ?? entry.effect_id;
	return typeof resource === "string" && resource !== "" ? resource : undefined;
}

function transitionEntry(entry: unknown): Obj | undefined {
	const object = asObj(entry);
	if (
		object?.type !== "transition" ||
		typeof object.id !== "string" ||
		object.id === "" ||
		resourceOf(object) === undefined ||
		typeof object.duration !== "number" ||
		!Number.isSafeInteger(object.duration) ||
		object.duration <= 0 ||
		typeof object.is_overlap !== "boolean"
	)
		return undefined;
	return object;
}

function transitionFromSegment(
	doc: VideoDocument,
	segment: Segment,
): Obj | undefined {
	const owned = Array.isArray(segment.capcut?.owned_entries)
		? segment.capcut.owned_entries
		: [];
	const sharedRoot = asObj(doc.capcut?.shared_entries);
	const shared = Array.isArray(sharedRoot?.transitions)
		? sharedRoot.transitions
		: [];
	for (const raw of owned) {
		const entry = asObj(raw);
		if (entry?.list !== "transitions") continue;
		const value =
			"value" in entry
				? transitionEntry(entry.value)
				: typeof entry.ref === "string"
					? transitionEntry(
							shared.find((item) => asObj(item)?.id === entry.ref),
						)
					: undefined;
		if (value) return value;
	}
	return undefined;
}

function transitionsFromDraft(path: string): Obj[] {
	let draft: ReturnType<typeof readDraftFolder>;
	try {
		draft = readDraftFolder(path);
	} catch (error) {
		if (error instanceof DraftReadError) failEdit("not_found", error.message);
		throw error;
	}
	const info = asObj(
		JSON.parse(readFileSync(join(draft.root, draft.timelinePath), "utf8")),
	);
	const draftLists = asObj(info?.[CAPCUT_DRAFT_LISTS_KEY]);
	const transitions = Array.isArray(draftLists?.transitions)
		? draftLists.transitions
				.map(transitionEntry)
				.filter((entry): entry is Obj => entry !== undefined)
		: [];
	if (transitions.length === 0) return [];
	const byId = new Map(
		transitions.map((entry) => [entry.id as string, entry] as const),
	);
	const used = new Set<string>();
	for (const track of Array.isArray(info?.tracks) ? info.tracks : []) {
		const trackObject = asObj(track);
		for (const segment of Array.isArray(trackObject?.segments)
			? trackObject.segments
			: []) {
			const segmentObject = asObj(segment);
			for (const ref of Array.isArray(segmentObject?.[CAPCUT_EXTRA_REFS_KEY])
				? segmentObject[CAPCUT_EXTRA_REFS_KEY]
				: []) {
				if (typeof ref === "string" && byId.has(ref)) used.add(ref);
			}
		}
	}
	return transitions.filter((entry) => used.has(entry.id as string));
}

function sameJson(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

function chooseTransition(
	doc: VideoDocument,
	segment: Segment,
	args: TransitionArgs,
	flags: EditFlags,
): Obj {
	const current = transitionFromSegment(doc, segment);
	const donor =
		args.donor === undefined
			? []
			: transitionsFromDraft(userPath(args.donor, flags.cwd));
	const requested = args.resource;
	const candidates = donor.length > 0 ? donor : current ? [current] : [];
	const matching = requested
		? candidates.filter((entry) => resourceOf(entry) === requested)
		: candidates;
	if (matching.length === 0)
		failEdit(
			"needs_mapping",
			requested
				? `no saved transition for resource ${requested}; add it in CapCut first or pass --donor <draft> containing that transition`
				: "the target has no transition fields; add the transition in CapCut first or pass --donor <draft>",
		);
	if (matching.length > 1)
		failEdit(
			"bad_request",
			`the donor contains ${matching.length} transitions${requested ? ` for resource ${requested}` : ""}; pass --resource to choose one`,
		);
	const base = { ...(matching[0] as Obj) };
	const resource = requested ?? resourceOf(base);
	if (!resource)
		failEdit("bad_request", "the saved transition has no resource id");
	if (args.duration !== undefined) {
		const duration = parseTime(args.duration, "--duration");
		if (duration <= 0 || !Number.isSafeInteger(duration))
			failUsage("--duration must be a positive whole time");
		base.duration = duration;
	}
	if (args.name !== undefined) base.name = args.name;
	if (args.overlap !== undefined)
		base.is_overlap = parseOnOff(args.overlap, "--overlap");
	if (requested !== undefined) {
		base.resource_id = requested;
		if ("effect_id" in base) base.effect_id = requested;
	}
	const identityChanged = donor.length > 0 || requested !== undefined;
	if (identityChanged)
		base.id = derivedId(
			"transition",
			segment.id,
			resource,
			String(base.duration),
			String(base.is_overlap),
		);
	if (!sameJson(base.type, "transition"))
		failEdit("bad_request", "the saved entry is not a transition");
	return base;
}

export function runTransitionSet(
	draftInput: string,
	args: TransitionArgs,
	flags: EditFlags,
): Promise<EditResult> {
	if (args.segment?.length !== 1 || !args.segment[0])
		failUsage("give exactly one --segment <left-segment-id>");
	if (args.off) {
		if (
			args.resource !== undefined ||
			args.donor !== undefined ||
			args.duration !== undefined ||
			args.name !== undefined ||
			args.overlap !== undefined
		)
			failUsage("--off takes no transition value flags");
		return applyEdit(
			draftInput,
			(doc) => ({
				name: "capcut transition set",
				commands: [
					{
						type: "segment.set_transition",
						params: {
							segment_id: findSegment(doc, args.segment?.[0] as string).segment
								.id,
							entry: null,
						},
					},
				],
				warnings: [
					"Fishcut removes the transition entry from the CapCut draft; it does not render transitions",
				],
			}),
			flags,
		);
	}
	if (args.name === "") failUsage("--name cannot be empty");
	return applyEdit(
		draftInput,
		(doc) => {
			const segment = findSegment(doc, args.segment?.[0] as string).segment;
			const entry = chooseTransition(doc, segment, args, flags);
			return {
				name: "capcut transition set",
				commands: [
					{
						type: "segment.set_transition",
						params: { segment_id: segment.id, entry },
					},
				],
				warnings: [
					"Fishcut preserves this transition for CapCut and does not render it",
				],
			};
		},
		flags,
	);
}
