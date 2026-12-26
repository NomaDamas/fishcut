// Base class for kinds. A kind owns its field declarations, defaults and validation; the data it reads
// stays plain JSON. Subclasses declare fields and may add cross-field checks in checkSegment / checkAsset.
import type {
	Asset,
	KindContract,
	Props,
	Segment,
	TrackType,
	ValidationError,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import {
	checkProps,
	checkValue,
	defaultsOf,
	describeFields,
	type Field,
	type FieldSchema,
} from "./fields.ts";

export abstract class Kind implements KindContract {
	abstract readonly id: string;
	abstract readonly label: string;
	abstract readonly tracks: readonly TrackType[];
	abstract readonly segmentFields: FieldSchema;
	abstract readonly assetFields: FieldSchema;
	readonly timed: boolean = false;
	readonly needsSource: boolean = false;
	/** May sit on the main track (glossary 메인 트랙). Video and pictures say yes. */
	readonly mainTrack: boolean = false;
	/** Assets own an inner timeline (glossary 복합 조각). Only the compound kind says yes. */
	readonly nestsTimeline: boolean = false;

	acceptsTrack(type: TrackType): boolean {
		return this.tracks.includes(type);
	}

	acceptsMainTrack(_asset: Asset): boolean {
		return this.mainTrack;
	}

	hasField(field: string): boolean {
		return Object.hasOwn(this.segmentFields, field);
	}

	assetField(field: string): Field | undefined {
		return Object.hasOwn(this.assetFields, field)
			? this.assetFields[field]
			: undefined;
	}

	isAnimatable(field: string): boolean {
		const f = this.hasField(field) ? this.segmentFields[field] : undefined;
		return f?.type === "number" && f.animatable === true;
	}

	segmentDefaults(): Props {
		return defaultsOf(this.segmentFields);
	}

	assetDefaults(): Props {
		return defaultsOf(this.assetFields);
	}

	standsInFor(_asset: Asset): string | undefined {
		return undefined;
	}

	assetDuration(asset: Asset): number | undefined {
		const d = asset.props.duration_us;
		return typeof d === "number" ? d : undefined;
	}

	validateFieldValue(
		field: string,
		value: Json,
		path: string,
	): ValidationError[] {
		const f = this.hasField(field) ? this.segmentFields[field] : undefined;
		return f ? checkValue(f, value, path) : [];
	}

	validateAsset(asset: Asset, path: string): ValidationError[] {
		const errors = checkProps(this.assetFields, asset.props, `${path}.props`);
		return errors.length > 0 ? errors : this.checkAsset(asset, path);
	}

	validateSegment(
		segment: Segment,
		asset: Asset,
		track: TrackType,
		path: string,
	): ValidationError[] {
		const errors = checkProps(
			this.segmentFields,
			segment.props,
			`${path}.props`,
		);
		return errors.length > 0
			? errors
			: this.checkSegment(segment, asset, track, path);
	}

	/** Extra checks after the asset props passed their declarations. */
	protected checkAsset(_asset: Asset, _path: string): ValidationError[] {
		return [];
	}

	/** Extra checks after the segment props passed their declarations. */
	protected checkSegment(
		_segment: Segment,
		_asset: Asset,
		_track: TrackType,
		_path: string,
	): ValidationError[] {
		return [];
	}

	describe(): Json {
		return {
			id: this.id,
			label: this.label,
			tracks: [...this.tracks],
			timed: this.timed,
			needsSource: this.needsSource,
			segmentFields: describeFields(this.segmentFields),
			assetFields: describeFields(this.assetFields),
		};
	}
}
