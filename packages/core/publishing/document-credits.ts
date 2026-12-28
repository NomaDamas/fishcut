// 출처 표기 (glossary) read from a video document: the credit lines of the fetched files a playing segment uses, as they
// are or through a file made from them, one per source page (`creditsOf`). It lives apart from credits.ts because it
// reads the document and the document's language (`languageOfDocument`, templates), while credits.ts (the words, one
// line, joining a list to a description) needs only the kernel, so the publish review (review.ts) can compose a
// description without loading the editor (#1873).
import {
	type Asset,
	allTracks,
	backdropAssetId,
	originRecordOf,
	sourceRecordOf,
	type VideoDocument,
} from "../document/index.ts";
import {
	type LicenseInfo,
	licenseInfoOf,
	type SourceRecord,
} from "../kernel/index.ts";
import { languageOfDocument } from "../templates/index.ts";
import { type CreditChange, creditLine } from "./credits.ts";

/** A segment counts as playing the whole file when it starts and ends within this much of the file's edges. */
const WHOLE_SLACK_US = 50_000;

export interface Credits {
	/** Licenses whose credit is required (CC BY, CC BY-SA, ...): the description must carry these. */
	readonly required: readonly string[];
	/** Every other allowed license (CC0, ...): a person may add these; nothing requires them. */
	readonly optional: readonly string[];
}

/** Does any playing segment use only part of the file? */
function trimmed(doc: VideoDocument, asset: Asset): boolean {
	const length = asset.props.duration_us;
	for (const track of allTracks(doc))
		for (const s of track.segments) {
			if (s.asset_id !== asset.id || s.disabled || !s.source) continue;
			if (s.source.in_us > WHOLE_SLACK_US) return true;
			if (
				typeof length === "number" &&
				s.source.out_us < length - WHOLE_SLACK_US
			)
				return true;
		}
	return false;
}

/** The assets the video shows or sounds: what every playing segment points at, and the picture of an image 배경 채우기. */
function playedAssets(doc: VideoDocument): Set<string> {
	const out = new Set<string>();
	// 복합 조각 inner timelines too: their files play in the video (document/timelines.ts)
	for (const track of allTracks(doc))
		for (const s of track.segments) {
			if (s.disabled) continue;
			out.add(s.asset_id);
			// the planner's own condition: the picture's id stays on the segment after the fill becomes a colour or a blur
			const picture = backdropAssetId(s.props);
			if (s.props.backdrop === "image" && picture !== undefined)
				out.add(picture);
		}
	return out;
}

/** The credit lines of the fetched files a playing segment uses, one per source page, in asset order. */
export function creditsOf(doc: VideoDocument): Credits {
	const used = playedAssets(doc);
	const pages = new Map<
		string,
		{ record: SourceRecord; license: LicenseInfo; uses: CreditChange[] }
	>();
	for (const asset of doc.assets) {
		if (!used.has(asset.id)) continue;
		const own = sourceRecordOf(asset);
		const record = own ?? originRecordOf(asset);
		const license = record && licenseInfoOf(record.license_id);
		if (!license) continue;
		const page = pages.get(record.source_url) ?? {
			record,
			license,
			uses: [],
		};
		pages.set(record.source_url, page);
		if (!own) page.uses.push("modified");
		else if (trimmed(doc, asset)) page.uses.push("trimmed");
	}
	const required: string[] = [];
	const optional: string[] = [];
	const language = languageOfDocument(doc);
	for (const { record, license, uses } of pages.values()) {
		const change = uses.includes("modified") ? "modified" : uses[0];
		(license.credit === "required" ? required : optional).push(
			creditLine(record, change, language),
		);
	}
	return { required, optional };
}
