/** A relative path with `/` separators that stays inside its folder: no root, drive letter, `\`, empty, `.` or `..` part. */
export function isPortablePath(path: string): boolean {
	if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
	if (/^[A-Za-z]:/.test(path)) return false;
	return path.split("/").every((p) => p !== "" && p !== "." && p !== "..");
}
