// Bun's runtime transpiler skips its disk cache for source files under 4 KiB.
// Keep the macro invocation here so another checkout cannot supply a stale
// expansion or an unexpanded call through that cache. Each start/build reads
// its own JSON files; the browser bundle contains only the resulting data.
import { readRegistry } from "./registry.ts" with { type: "macro" };

export const templateData = readRegistry();
