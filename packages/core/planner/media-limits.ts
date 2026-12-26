// Limits of the media readers. A video file is never read whole for its picture (#1341, #1305): the preview and the
// export page read the index and the samples by byte range, whatever the file size. Only the sound is decoded from
// a whole file (the audio preview, `decodeAudioData`).

/**
 * A video file larger than this is not downloaded whole for its sound (#1305): the preview asks for a lossless
 * audio-only copy instead (apps/server/src/derived-media.ts `soundFile`). A smaller file is served as it is, so the
 * preview decodes the very bytes the export decodes.
 */
export const SOUND_WHOLE_LIMIT_BYTES = 128 * 1024 * 1024;
