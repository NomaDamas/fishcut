// CapCut draft <-> core document (goal capcut-render row 5 part B). Node only (derived ids use node:crypto); import it
// as `@fishcut/core/capcut/document`.

export { ANIMATION_LIST } from "./animation.ts";
export {
	DraftNamespaceUnknown,
	DraftWriteUnsupported,
	documentToDraft,
	replaceContentText,
} from "./from-document.ts";
export { CAPCUT_ID, derivedId, projectIdOf } from "./ids.ts";
export { draftEntry, segmentEntries } from "./mapping.ts";
export {
	isNamespace,
	NAMESPACE_FILE,
	type Namespace,
	serializeNamespace,
} from "./namespace.ts";
export {
	hasUnmappedSpeed,
	NATIVE_SPEED_BEZIER,
	targetKnots,
	validSpeedPoints,
} from "./speed-curve.ts";
export {
	DraftImportError,
	draftToDocument,
	type ImportOptions,
	type ImportReport,
	type MediaFile,
	type MediaRef,
	type MediaResolver,
} from "./to-document.ts";
export { COMPOUND_UNMAPPED } from "./unmapped.ts";
