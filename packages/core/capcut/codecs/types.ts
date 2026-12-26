// One draft codec per CapCut layout generation. A codec says which drafts it understands and where the facts of a
// draft folder live; the byte-exact reading and writing is shared (json-lossless.ts, draft-folder.ts).

/** What a draft says about the app that saved it (draft_info.json). */
export interface DraftVersion {
	/** `last_modified_platform.app_version`, e.g. "9.8.0"; undefined when the draft has none. */
	readonly lastModifiedApp: string | undefined;
	/** `platform.app_version`: the app that created the draft. */
	readonly createdApp: string | undefined;
	/** `new_version`, e.g. "193.0.0"; its leading number is the layout generation key. */
	readonly newVersion: string | undefined;
	/** `version`, e.g. 360000. */
	readonly version: number | undefined;
}

export interface DraftCodec {
	/** Stable id, one per layout generation (`capcut-intl-gen1`). */
	readonly id: string;
	readonly describes: string;
	/** `new_version` major numbers this codec reads, inclusive. */
	readonly newVersionMajor: readonly [number, number];
	/** True when the codec reads a draft with this version. */
	accepts(version: DraftVersion): boolean;
	/** Draft folder files, relative to the folder, that make up a draft and that the codec knows by name. */
	readonly knownFiles: readonly string[];
}
