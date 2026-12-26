// The one check of an image file's type by its first bytes (PNG, JPEG, WebP). The `image.generate` worker (what any
// service sent) and the Codex provider (what the agent wrote) both use it, so a file is never taken for an image by
// its name.

/** ".png", ".jpg" or ".webp" from the first bytes of the file, or undefined when it is none of the three. */
export function imageExtension(bytes: Uint8Array): string | undefined {
	const at = (i: number, ...v: number[]) =>
		v.every((b, k) => bytes[i + k] === b);
	if (at(0, 0x89, 0x50, 0x4e, 0x47)) return ".png";
	if (at(0, 0xff, 0xd8, 0xff)) return ".jpg";
	if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))
		return ".webp";
	return undefined;
}
