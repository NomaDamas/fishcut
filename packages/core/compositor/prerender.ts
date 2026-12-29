import type { DrawOp, FillOp, FramePlan, Matrix } from "../planner/plan.ts";
import { hashPlan } from "../planner/planner.ts";

export interface PrerenderIdentity {
	clip_fingerprint: string;
	effect_fingerprint: string;
	keyframe_fingerprint: string;
	global_settings_fingerprint: string;
	coverage_fingerprint: string;
}

export interface CoveredClipResult {
	plan: FramePlan;
	removed_segment_ids: readonly string[];
	coverage_fingerprint: string;
}

/**
 * Identity domains mirrored from CapCut's pre-render parser. The planner has
 * already evaluated keyframes, so the keyframe domain records the resolved
 * per-frame geometry and glyph positions rather than raw document fields.
 */
export function prerenderIdentity(plan: FramePlan): PrerenderIdentity {
	const coverage = removeFullyCoveredClips(plan);
	return {
		clip_fingerprint: hashPlan(
			plan.ops
				.filter((op) => op.kind === "video" || op.kind === "image")
				.map((op) => ({
					kind: op.kind,
					segment_id: op.segment_id,
					source: op.source,
					source_us: op.kind === "video" ? op.source_us : 0,
					frame: op.kind === "video" ? op.frame : 0,
					dst: op.dst,
					clip: op.clip,
					alpha: op.alpha,
					matrix: op.matrix,
				})),
		),
		effect_fingerprint: hashPlan(
			plan.ops.map((op) => ({
				segment_id: op.segment_id,
				adjust: op.adjust,
				blend: op.blend,
				mask: "mask" in op ? op.mask : undefined,
				chroma: "chroma" in op ? op.chroma : undefined,
				blur: "blur" in op ? op.blur : undefined,
				backdropBounds: "backdropBounds" in op ? op.backdropBounds : undefined,
				radius: op.kind === "fill" ? op.radius : undefined,
				color: op.kind === "fill" || op.kind === "text" ? op.color : undefined,
				stroke: op.kind === "text" ? op.stroke : undefined,
				shadow: op.kind === "text" ? op.shadow : undefined,
				glow: op.kind === "text" ? op.glow : undefined,
			})),
		),
		keyframe_fingerprint: hashPlan({
			frame: plan.frame,
			time_us: plan.time_us,
			ops: plan.ops.map((op) => ({
				segment_id: op.segment_id,
				opacity: op.opacity,
				matrix: op.matrix,
				glyphs: op.kind === "text" ? op.glyphs : undefined,
			})),
		}),
		global_settings_fingerprint: hashPlan({
			width: plan.width,
			height: plan.height,
			fps: plan.fps,
			background: plan.background,
		}),
		coverage_fingerprint: coverage.coverage_fingerprint,
	};
}

/**
 * Remove picture clips that are provably hidden by a later opaque full-canvas
 * fill. Any transform, alpha, mask, blend, effect, or rounded corner makes the
 * cover ineligible, so the safe result is conservative and often unchanged.
 */
export function removeFullyCoveredClips(plan: FramePlan): CoveredClipResult {
	const coverIndexes = plan.ops.flatMap((op, index) =>
		isOpaqueCanvasCover(op, plan) ? [index] : [],
	);
	if (coverIndexes.length === 0)
		return {
			plan,
			removed_segment_ids: [],
			coverage_fingerprint: hashPlan({
				removed: [],
				kept: plan.ops.map((op) => op.segment_id),
			}),
		};
	const lastCover = Math.max(...coverIndexes);
	const removed = plan.ops
		.slice(0, lastCover)
		.filter((op) => op.kind === "video" || op.kind === "image")
		.map((op) => op.segment_id);
	if (removed.length === 0)
		return {
			plan,
			removed_segment_ids: [],
			coverage_fingerprint: hashPlan({
				removed: [],
				kept: plan.ops.map((op) => op.segment_id),
			}),
		};
	const removedSet = new Set(removed);
	const next = plan.ops.filter((op) => !removedSet.has(op.segment_id));
	return {
		plan: { ...plan, ops: next },
		removed_segment_ids: removed,
		coverage_fingerprint: hashPlan({
			removed,
			kept: next.map((op) => op.segment_id),
		}),
	};
}

function isOpaqueCanvasCover(op: DrawOp, plan: FramePlan): op is FillOp {
	if (op.kind !== "fill") return false;
	if (op.opacity !== 1 || op.radius !== undefined || op.mask) return false;
	if (
		op.blend ||
		op.adjust ||
		op.world_clip ||
		op.world_clip_matrix ||
		op.inner_clips
	)
		return false;
	if (op.matrix && !isIdentity(op.matrix)) return false;
	if (
		op.dst.x !== 0 ||
		op.dst.y !== 0 ||
		op.dst.w !== plan.width ||
		op.dst.h !== plan.height
	)
		return false;
	const alpha = parseAlpha(op.color);
	return alpha === 255;
}

function parseAlpha(color: string): number | undefined {
	const value = color.trim();
	const match = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
	if (!match) return undefined;
	return value.length === 9 ? Number.parseInt(value.slice(7, 9), 16) : 255;
}

function isIdentity(matrix: Matrix): boolean {
	return (
		matrix[0] === 1 &&
		matrix[1] === 0 &&
		matrix[2] === 0 &&
		matrix[3] === 1 &&
		matrix[4] === 0 &&
		matrix[5] === 0
	);
}
