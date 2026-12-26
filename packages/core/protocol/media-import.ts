/** Filename hints for desktop imports. The daemon verifies each uploaded file with ffprobe. */
export type DesktopMediaKind = "image" | "video" | "audio";

/** Where a project keeps the files a person brought in, under the names they came with. */
export const MEDIA_IMPORT_FOLDER = "media/imported";

const EXTENSIONS: Record<DesktopMediaKind, readonly string[]> = {
	image: [
		".png",
		".jpg",
		".jpeg",
		".gif",
		".webp",
		".bmp",
		".tif",
		".tiff",
		".heic",
		".heif",
		".avif",
		".jfif",
		".apng",
	],
	video: [".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".ogv"],
	audio: [
		".wav",
		".mp3",
		".m4a",
		".aac",
		".flac",
		".ogg",
		".oga",
		".opus",
		".aif",
		".aiff",
		".m4b",
		".caf",
		".amr",
	],
};

/** Native pickers can use a known extension even when the operating system has no MIME mapping for it. */
export const DESKTOP_MEDIA_ACCEPT = [
	"image/*",
	"video/*",
	"audio/*",
	...Object.values(EXTENSIONS).flat(),
].join(",");

export function desktopMediaKind(name: string): DesktopMediaKind | undefined {
	const suffix = name.slice(name.lastIndexOf(".")).toLowerCase();
	if (EXTENSIONS.image.includes(suffix)) return "image";
	if (EXTENSIONS.video.includes(suffix)) return "video";
	if (EXTENSIONS.audio.includes(suffix)) return "audio";
	return undefined;
}
