// The file names a CapCut draft's media may have: what an import copies into a project (media-check.ts), and so what a
// project bundle may bring back (project/bundle.ts). Pure, so the browser can load it.

export const VIDEO_EXTENSIONS = [
	".mp4",
	".mov",
	".m4v",
	".mkv",
	".webm",
	".avi",
	".mpg",
	".mpeg",
	".mts",
	".m2ts",
	".3gp",
	".wmv",
	".flv",
] as const;
export const AUDIO_EXTENSIONS = [
	".mp3",
	".wav",
	".aac",
	".m4a",
	".flac",
	".ogg",
	".opus",
	".aiff",
	".aif",
	".wma",
] as const;
export const IMAGE_EXTENSIONS = [
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".heic",
	".heif",
	".bmp",
	".tif",
	".tiff",
] as const;

/**
 * CapCut's cache names a downloaded picture `<hash>.image` whatever it holds. The name says nothing, so the content
 * decides (picture magic bytes, media-check.ts) and import gives the copy the extension of what it holds (`sniffedExtension`).
 */
export const SNIFFED_EXTENSIONS = [".image"] as const;
