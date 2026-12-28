// The window's clipboard for 복사, 잘라내기 and 특성 복사 (glossary, #1168). View state: it is not in the document, it is
// not undoable and it is not the system clipboard. Only 붙여넣기 and 특성 붙여넣기 change the document, as commands.
// A 조각 복사 also replaces the system clipboard with a sign nobody sees (paste.ts, #2399), so a file copied earlier cannot outrank it.
import {
	type CapcutFields,
	findAsset,
	findSegment,
	type Keyframe,
	type Props,
	type SourceClock,
	type SourceRange,
	type VideoDocument,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { TEXT_COMBO_FIELDS } from "@fishcut/core/kinds";
import { Store } from "@/shared/lib";
import { type ClaimResult, claimSystemClipboard } from "./paste.ts";

/** A segment as 복사 keeps it: what `segment.paste` takes, plus the track it came from. */
export interface SegmentCopy {
	readonly kind: string;
	readonly asset_id: string;
	readonly duration_us: number;
	readonly source?: SourceRange;
	readonly source_clock?: SourceClock;
	readonly props: Props;
	readonly keyframes?: { readonly [prop: string]: readonly Keyframe[] };
	readonly disabled?: true;
	/** A CapCut 조각's settings travel with the copy (CapCut keeps them on copy and paste). */
	readonly capcut?: CapcutFields;
	readonly track_id: string;
	readonly track_type: "visual" | "audio";
}

/** The looks 특성 복사 keeps: segment props and keyframes, and a made asset's props (text style) without content. */
export interface AttributesCopy {
	readonly kind: string;
	readonly props: Props;
	readonly keyframes?: { readonly [prop: string]: readonly Keyframe[] };
	readonly asset_props?: Props;
}

export interface ClipboardState {
	readonly segment: SegmentCopy | null;
	readonly attributes: AttributesCopy | null;
}

export class Clipboard {
	readonly store = new Store<ClipboardState>({
		segment: null,
		attributes: null,
	});

	/** `claim` replaces the system clipboard with the 조각 복사's sign (paste.ts); a test swaps it. */
	constructor(
		private readonly claim: () => Promise<ClaimResult> = claimSystemClipboard,
	) {}

	get state(): ClipboardState {
		return this.store.get();
	}

	/** 복사: false when the segment is not in the document. */
	copySegment(doc: VideoDocument, segmentId: string): boolean {
		const found = findSegment(doc, segmentId);
		if (!found) return false;
		const { segment: s, track } = found;
		const copy: SegmentCopy = {
			kind: s.kind,
			asset_id: s.asset_id,
			duration_us: s.duration_us,
			...(s.source ? { source: s.source } : {}),
			...(s.source_clock ? { source_clock: s.source_clock } : {}),
			props: s.props,
			...(s.keyframes ? { keyframes: s.keyframes } : {}),
			...(s.disabled ? { disabled: true as const } : {}),
			...(s.capcut ? { capcut: s.capcut } : {}),
			track_id: track.id,
			track_type: track.type,
		};
		this.store.set((st) => ({ ...st, segment: copy }));
		// the most recent copy wins: this one replaces a file the system clipboard still holds. A refused write
		// leaves that file there (paste.ts), which is no reason to fail the copy.
		void this.claim().catch(() => false);
		return true;
	}

	/** 특성 복사: false when the segment is not in the document. */
	copyAttributes(doc: VideoDocument, segmentId: string): boolean {
		const found = findSegment(doc, segmentId);
		if (!found) return false;
		const s = found.segment;
		const asset = findAsset(doc, s.asset_id);
		const style: { [f: string]: Json } = {};
		// a made asset (text, solid) carries looks; a file's props, and a 복합 조각's (its inner timeline's size and
		// length), are facts
		if (asset && asset.source === undefined && !asset.timeline)
			for (const [f, v] of Object.entries(asset.props))
				if (f !== "text" && !TEXT_COMBO_FIELDS.some((field) => field === f))
					style[f] = v;
		const copy: AttributesCopy = {
			kind: s.kind,
			props: s.props,
			...(s.keyframes ? { keyframes: s.keyframes } : {}),
			...(Object.keys(style).length > 0 ? { asset_props: style } : {}),
		};
		this.store.set((st) => ({ ...st, attributes: copy }));
		return true;
	}
}
