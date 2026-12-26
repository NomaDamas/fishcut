// CapCut draft support (goal capcut-render): resource classification today; codec and render rows follow. See README.md.

export { CAPCUT_CACHE_PROVIDER, inCapcutCache } from "./cache-place.ts";
export { CODECS, codecFor } from "./codecs/registry.ts";
export type { DraftCodec, DraftVersion } from "./codecs/types.ts";
export * from "./json-lossless.ts";
export { isCapcutBlendMode } from "./look.ts";
export * from "./resources.ts";
export * from "./version.ts";
// The draft folder reader/writer uses node:fs, so it is imported from "./draft/draft-folder.ts" directly, not from here.
