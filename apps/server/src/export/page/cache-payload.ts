export type RenderCachePayload = ArrayBuffer | Uint8Array<ArrayBufferLike>;

/** Normalize an IPC cache hit to the ArrayBuffer shape expected by the frame sink. */
export function frameBufferOf(payload: RenderCachePayload): ArrayBuffer {
	if (payload instanceof ArrayBuffer) return payload;
	return payload.buffer.slice(
		payload.byteOffset,
		payload.byteOffset + payload.byteLength,
	) as ArrayBuffer;
}
