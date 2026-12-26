// What the document validator needs from a kind. `packages/core/kinds` implements it with classes;
// the document only depends on this contract, so adding a kind never edits the validator.

import type { Json } from "../kernel/index.ts";
import type { ValidationError } from "./errors.ts";
import type { Asset, Props, Segment, TrackType } from "./types.ts";

export interface KindContract {
	readonly id: string;
	/** Segments carry a source range and the asset has a duration. */
	readonly timed: boolean;
	/** Assets of this kind must have a file locator. */
	readonly needsSource: boolean;
	/** Assets of this kind own an inner timeline (`Asset.timeline`, glossary 복합 조각); absent = false. */
	readonly nestsTimeline?: boolean;
	acceptsTrack(type: TrackType): boolean;
	/**
	 * A segment of this kind playing `asset` may sit on the main track (glossary 메인 트랙): video and pictures, and a
	 * placeholder standing in for one of them.
	 */
	acceptsMainTrack(asset: Asset): boolean;
	hasField(field: string): boolean;
	/** An asset field this kind declares (`optional`: it may be absent), or undefined when it has none of that name. */
	assetField(field: string): { readonly optional?: boolean } | undefined;
	isAnimatable(field: string): boolean;
	segmentDefaults(): Props;
	assetDefaults(): Props;
	/**
	 * An asset of this kind may stand in for another kind's asset (e.g. "rendering..." placeholder for
	 * a video). Returns that kind id, or undefined. A segment may use an asset of its own kind or one that
	 * stands in for it, so regenerating a cut keeps the segment and its edits.
	 */
	standsInFor(asset: Asset): string | undefined;
	/** Playable length of the asset in µs, when the kind knows it. */
	assetDuration(asset: Asset): number | undefined;
	validateFieldValue(
		field: string,
		value: Json,
		path: string,
	): ValidationError[];
	/** Called with an asset whose `props` is a plain object. */
	validateAsset(asset: Asset, path: string): ValidationError[];
	/** Called with a segment whose `props` is a plain object and whose asset has this kind. */
	validateSegment(
		segment: Segment,
		asset: Asset,
		track: TrackType,
		path: string,
	): ValidationError[];
}

export interface KindLookup {
	get(id: string): KindContract | undefined;
}
