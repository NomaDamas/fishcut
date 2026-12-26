// The shared library (packages/core/library/README.md): the assets several projects use, by path. Node only, not
// part of the browser bundle. The audio files are not in git; packages/core/library/audio holds their index and pin
// (pack.json), and `fishcut library install|link` (packages/core/addons/audio-pack.ts, in the app and a checkout) puts
// the files in the data folder's audio-pack addon (packages/core/addons/README.md).
import { resolve } from "node:path";

/** The library folder. Rows of audio/index.jsonl name their files relative to it (`audio/sfx/...`). */
export const LIBRARY_DIR = import.meta.dir;

/**
 * The repository fonts (Pretendard, OFL): the family the text-style presets name, copied into every started
 * composition and read by the export after a project's own `fonts/` (apps/server/src/export/fonts.ts).
 */
export const LIBRARY_FONTS = resolve(LIBRARY_DIR, "fonts");

/** The audio index and the linked sound folders of this checkout (apps/server/src/library.ts). */
export const LIBRARY_AUDIO = resolve(LIBRARY_DIR, "audio");
