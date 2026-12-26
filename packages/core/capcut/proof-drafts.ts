// Small CapCut draft_info.json shapes for the Proof harness tests (apps/cli/test). CapCut's own field names stay in
// packages/core/capcut, where the glossary allows them; the tests build drafts through these.

/** `{<resources>: {<kind>: [...]}, tracks}`: a draft with the given resource lists and tracks. */
export function draftInfo(
	kinds: Record<string, unknown[]> = {},
	tracks: unknown[] = [],
): { materials: Record<string, unknown[]>; tracks: unknown[] } {
	return { materials: kinds, tracks };
}

/** One track whose only 조각 points at a resource id that no resource list holds (a dangling reference). */
export function danglingTrack(id = "gone"): unknown {
	return { segments: [{ material_id: id, extra_material_refs: [] }] };
}

/** The draft with one resource list replaced, leaving all track references as they were. */
export function withKind(
	draft: unknown,
	kind: string,
	entries: unknown[],
): unknown {
	const root = draft as { materials: Record<string, unknown> };
	return { ...root, materials: { ...root.materials, [kind]: entries } };
}

/** The draft with one resource kind removed. */
export function withoutKind(draft: unknown, kind: string): unknown {
	const copy = JSON.parse(JSON.stringify(draft)) as {
		materials: Record<string, unknown>;
	};
	delete copy.materials[kind];
	return copy;
}

/** A row of docs/capcut/unsupported.md: feature id, the draft field of one resource kind, a reason. */
export function unsupportedRow(feature: string, kind: string): string {
	return `| \`${feature}\` | \`materials.${kind}\` | a reason |`;
}

const EFFECT_FIXTURE = {
	asset: "5EEDFF00-0000-4000-8000-000000000001",
	segment: "5EEDFF00-0000-4000-8000-000000000002",
	track: "5EEDFF00-0000-4000-8000-000000000003",
};

interface EffectFixtureOptions {
	readonly path: string;
	readonly resource: string;
	readonly alternatePath?: string;
	readonly variant?:
		| "duplicate"
		| "unlinked"
		| "active"
		| "missing-default"
		| "bad-link"
		| "float32"
		| "adjusted"
		| "orphan-first"
		| "shared-link"
		| "nondefault-segment"
		| "non-string-metadata";
}

export function withVideoEffect(
	draft: unknown,
	options: EffectFixtureOptions,
): unknown {
	const { path, resource, variant, alternatePath } = options;
	const info = draft as { tracks: unknown[] };
	const effect = {
		id: EFFECT_FIXTURE.asset,
		resource_id: resource,
		effect_id: resource,
		name: "Synthetic Halo",
		category_id: variant === "non-string-metadata" ? 19 : "610001",
		category_name: "Synthetic Lighting",
		path,
		type: "video_effect",
		sub_type: 0,
		item_effect_type: 0,
		apply_target_type: 2,
		time_range: null,
		apply_time_range: null,
		bind_segment_id: variant === "active" ? EFFECT_FIXTURE.segment : "",
		common_keyframes: [],
		effect_mask: [],
		disable_effect_faces: [],
		platform: "all",
		source_platform: 1,
		version: "",
		formula_id: "",
		transparent_params: "",
		sdk_extra: "",
		aigc_current_artifact_cnt: 0,
		value: 1,
		adjust_params: [
			{
				name: "synthetic_speed",
				default_value: 0.3333333333,
				value: 0.3333333333,
			},
			{
				name: "synthetic_strength",
				donor_param_note: "synthetic private parameter note",
				default_value:
					variant === "missing-default"
						? undefined
						: variant === "float32"
							? Math.fround(0.4)
							: 0.4,
				value:
					variant === "adjusted"
						? 0.6
						: variant === "float32"
							? Math.fround(0.4)
							: 0.4,
			},
		],
		request_id: "synthetic-donor-request",
		future_test_field: {
			old_id: EFFECT_FIXTURE.segment,
			private_note: "donor",
		},
	};
	const segment = {
		id: EFFECT_FIXTURE.segment,
		material_id: variant === "unlinked" ? "missing" : EFFECT_FIXTURE.asset,
		target_timerange: { start: 0, duration: 100_000 },
		source_timerange: null,
		render_timerange: { start: 0, duration: 0 },
		clip: null,
		speed: 1,
		volume: 1,
		visible: true,
		state: 0,
		enable_lut: false,
		enable_adjust: false,
		extra_material_refs: variant === "bad-link" ? ["unmapped"] : [],
		keyframe_refs: [],
		common_keyframes: [],
		render_index: 11002,
		track_render_index: info.tracks.length,
		desc: "synthetic private segment note",
		is_loop: variant === "nondefault-segment",
		future_segment_field: EFFECT_FIXTURE.asset,
	};
	const otherAsset = "5EEDFF00-0000-4000-8000-000000000004";
	const otherSegment = "5EEDFF00-0000-4000-8000-000000000005";
	const entries = [effect];
	const segments = [segment];
	if (variant === "duplicate") entries.push({ ...effect });
	if (variant === "orphan-first")
		entries.unshift({ ...effect, id: otherAsset });
	if (variant === "shared-link" || alternatePath !== undefined) {
		entries.push({ ...effect, id: otherAsset, path: alternatePath ?? path });
		segments.push({
			...segment,
			id: otherSegment,
			material_id: otherAsset,
			target_timerange: { start: 400_000, duration: 100_000 },
			extra_material_refs: variant === "shared-link" ? [effect.id] : [],
		});
	}
	return withKind(
		{
			...info,
			tracks: [
				...info.tracks,
				{
					type: "effect",
					id: EFFECT_FIXTURE.track,
					flag: 0,
					attribute: 0,
					is_default_name: true,
					name: "",
					segments,
				},
			],
		},
		"video_effects",
		entries,
	);
}

export function videoEffectsOf(draft: unknown): {
	readonly entries: Record<string, unknown>[];
	readonly tracks: {
		id: string;
		type: string;
		segments: Record<string, unknown>[];
	}[];
} {
	const info = draft as {
		materials: { video_effects?: Record<string, unknown>[] };
		tracks: { id: string; type: string; segments: Record<string, unknown>[] }[];
	};
	return {
		entries: info.materials.video_effects ?? [],
		tracks: info.tracks
			.filter((track) => track.type === "effect")
			.map((track) => ({
				...track,
				segments: track.segments.map(
					({ material_id, extra_material_refs, ...segment }) => ({
						...segment,
						assetId: material_id,
						extraRefs: extra_material_refs,
					}),
				),
			})),
	};
}

/** A synthetic tracking entry for the first overlay of a two-track draft. */
export function withTrackingOverlay(info: unknown) {
	const draft = structuredClone(info) as {
		materials: Record<string, unknown[]>;
		tracks: { segments: { id: string; clip: Record<string, unknown> }[] }[];
	};
	const target = draft.tracks[0]?.segments[0];
	const follower = draft.tracks[1]?.segments[0];
	if (!target || !follower) throw new Error("expected two tracks with clips");
	follower.clip.scale = { x: 0.2, y: 0.2 };
	const id = "5EEDFF00-0000-4000-8000-000000000004";
	const folder = "materials/videoTracking/synthetic";
	const entry = {
		id,
		enable_video_tracking: true,
		enable_scale: false,
		trackers: [
			{
				src_segment_id: follower.id,
				target_segment_id: target.id,
				data_path: folder,
			},
		],
	};
	draft.materials.video_trackings = [entry];
	const box = { left: 0.1, right: 0.2, top: 0.3, bottom: 0.4, pts: 0 };
	return {
		draft,
		id,
		folder,
		entry,
		boxes: { data: [box, { ...box, left: 0.4, right: 0.5, pts: 450_000 }] },
	};
}

/** The small tracking shape used by the read-only resources command tests. */
export function trackingResourcesFixture() {
	const range = { start: 0, duration: 1_000_000 };
	return withTrackingOverlay({
		canvas_config: { width: 160, height: 96 },
		...draftInfo(
			{ videos: [{ id: "video", type: "video", width: 160, height: 96 }] },
			["target", "follower"].map((id) => ({
				segments: [
					{ id, material_id: "video", target_timerange: range, clip: {} },
				],
			})),
		),
	});
}
