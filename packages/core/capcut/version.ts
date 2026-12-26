import type { DraftVersion } from "./codecs/types.ts";
import type { JsonNode } from "./json-lossless.ts";
import { decodeString, member } from "./json-lossless.ts";

function str(n: JsonNode | undefined, key: string): string | undefined {
	if (n?.t !== "obj") return undefined;
	const v = member(n, key)?.value;
	return v?.t === "str" ? decodeString(v.raw) : undefined;
}

function sub(n: JsonNode | undefined, key: string): JsonNode | undefined {
	return n && n.t === "obj" ? member(n, key)?.value : undefined;
}

/** Reads the version facts out of a parsed draft_info.json root. */
export function detectVersion(info: JsonNode): DraftVersion {
	const v = sub(info, "version");
	return {
		lastModifiedApp: str(sub(info, "last_modified_platform"), "app_version"),
		createdApp: str(sub(info, "platform"), "app_version"),
		newVersion: str(info, "new_version"),
		version: v?.t === "num" ? Number(v.raw) : undefined,
	};
}
