// The allowed-license table and the shape of a 출처 기록 (glossary): what a file fetched from an online source keeps, so
// the asset says where it came from, under which license and how to credit it. Nothing here reads a document: reading
// a 출처 기록 off an asset (`sourceRecordOf`) is in document/source-record.ts.
//
// The license rule (glossary 허용 라이선스, docs/decisions.md 2026-11-15 and
// 2026-11-16): a fetched file may carry a license only when it allows changes and commercial use, with
// one exception the person approved: videos and music from the Coverr API (non-commercial, `nc`). The ids are SPDX where SPDX
// has one and `LicenseRef-` otherwise; this table is the one list, and every id outside it is never fetched (other
// NC, ND, sampling, unknown).

/**
 * The license families a fetched file may carry: `cc0` (CC0), `pd` (public domain: the Public Domain Mark and NASA
 * media), `by` (CC BY: a credit line is required), `by-sa` (CC BY-SA: a credit line, and a video that uses it may have
 * to be shared under the same license), `site` (사이트 라이선스: a site's own license that allows commercial use and
 * changes, such as the Pexels License) and `nc` (비상업: only the Coverr API's videos and music, never in a post that earns
 * money). A search asks for families; with none named it looks for all of them.
 */
export const LICENSE_GROUPS = [
	"cc0",
	"pd",
	"by",
	"by-sa",
	"site",
	"nc",
] as const;
export type LicenseGroup = (typeof LICENSE_GROUPS)[number];

/** What a search looks for when the request names no family: every allowed family (decided 2026-11-15). */
export const DEFAULT_LICENSE_GROUPS: readonly LicenseGroup[] = LICENSE_GROUPS;

export interface LicenseInfo {
	/** SPDX id, or `LicenseRef-<name>` for a license SPDX does not list. */
	readonly id: string;
	readonly group: LicenseGroup;
	/** Short name for credit lines: `CC0 1.0`, `CC BY 4.0`, `Pexels License`. */
	readonly label: string;
	readonly url: string;
	/** `required`: a publish must carry its credit line (출처 표기); `optional`: the line is only offered. */
	readonly credit: "required" | "optional";
	/** False only for the Coverr API's license: a post that earns money must not use the file. */
	readonly commercial: boolean;
	/** The condition a credit line states after the license, so it is not hidden (CC BY-SA, NASA, Coverr API). */
	readonly condition?: string;
}

const CC_BY_VERSIONS = ["1.0", "2.0", "2.5", "3.0", "4.0"];
const CC_BY_SA_VERSIONS = ["1.0", "2.0", "2.5", "3.0", "4.0"];

/** The condition of CC BY-SA a credit line states: a video that uses the file may have to carry the same license. */
export const SHARE_ALIKE_CONDITION = "동일조건변경허락(CC BY-SA)";
/** The Coverr API's condition: never in a post that earns money. */
export const NON_COMMERCIAL_CONDITION = "비상업 이용만";

/** Every license a fetched file may carry, by id (read each license's page before adding one). */
export const ALLOWED_LICENSES: { readonly [id: string]: LicenseInfo } =
	Object.fromEntries(
		[
			{
				id: "CC0-1.0",
				group: "cc0",
				label: "CC0 1.0",
				url: "https://creativecommons.org/publicdomain/zero/1.0/",
				credit: "optional",
				commercial: true,
			} as const,
			{
				id: "LicenseRef-PDM-1.0",
				group: "pd",
				label: "Public Domain Mark 1.0",
				url: "https://creativecommons.org/publicdomain/mark/1.0/",
				credit: "optional",
				commercial: true,
			} as const,
			{
				id: "LicenseRef-NASA-Media",
				group: "pd",
				label: "NASA Images and Media Usage Guidelines",
				url: "https://www.nasa.gov/nasa-brand-center/images-and-media/",
				credit: "required",
				commercial: true,
				condition: "NASA 제공, NASA가 보증하지 않음",
			} as const,
			...CC_BY_VERSIONS.map(
				(v) =>
					({
						id: `CC-BY-${v}`,
						group: "by",
						label: `CC BY ${v}`,
						url: `https://creativecommons.org/licenses/by/${v}/`,
						credit: "required",
						commercial: true,
					}) as const,
			),
			...CC_BY_SA_VERSIONS.map(
				(v) =>
					({
						id: `CC-BY-SA-${v}`,
						group: "by-sa",
						label: `CC BY-SA ${v}`,
						url: `https://creativecommons.org/licenses/by-sa/${v}/`,
						credit: "required",
						commercial: true,
						condition: SHARE_ALIKE_CONDITION,
					}) as const,
			),
			{
				id: "LicenseRef-Pexels",
				group: "site",
				label: "Pexels License",
				url: "https://www.pexels.com/license/",
				credit: "optional",
				commercial: true,
			} as const,
			{
				id: "LicenseRef-Pixabay",
				group: "site",
				label: "Pixabay Content License",
				url: "https://pixabay.com/service/license-summary/",
				credit: "optional",
				commercial: true,
			} as const,
			{
				id: "LicenseRef-Coverr-API",
				group: "nc",
				label: "Coverr API (non-commercial)",
				url: "https://api.coverr.co/docs/",
				credit: "required",
				commercial: false,
				condition: NON_COMMERCIAL_CONDITION,
			} as const,
		].map((l) => [l.id, l]),
	);

/** The allowed license with this id, or undefined (never fetched). */
export function licenseInfoOf(id: string): LicenseInfo | undefined {
	return Object.hasOwn(ALLOWED_LICENSES, id) ? ALLOWED_LICENSES[id] : undefined;
}

export interface SourceRecord {
	/** The provider that found the file (`openverse`, `freesound`, `pexels`, ...). */
	readonly source: string;
	/** The source's own id for the item. */
	readonly source_id: string;
	/** The item's page at its source. */
	readonly source_url: string;
	readonly title: string;
	readonly author: string;
	readonly author_url: string | null;
	/** A license id of ALLOWED_LICENSES: `CC0-1.0`, `CC-BY-4.0`, `LicenseRef-Pexels`, ... */
	readonly license_id: string;
	readonly license_url: string;
	/** The full attribution sentence the source's license asks for. */
	readonly attribution_text: string;
	/** ISO time the file was fetched. Its presence is what makes a provenance a 출처 기록. */
	readonly fetched_at: string;
	/** Openverse: the site the item lives on (`freesound`, `wikimedia_audio`); null for a direct source. */
	readonly via: string | null;
	/** The file is the source's preview encoding, not the original upload. */
	readonly preview_only: boolean;
}

/** Which license family a license id belongs to; undefined for anything a fetched file may not carry. */
export function licenseGroupOf(id: string): LicenseGroup | undefined {
	return licenseInfoOf(id)?.group;
}
