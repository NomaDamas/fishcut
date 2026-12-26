// CapCut's draft-relative references use forward slashes on disk and in the codec.
export function draftPathParts(path: string): string[] | undefined {
	if (/^[a-z]:/i.test(path) || path.includes("\\") || path.includes("\0"))
		return undefined;
	const parts = path.split("/");
	return parts.some((part) => part === "" || part === "." || part === "..")
		? undefined
		: parts;
}
