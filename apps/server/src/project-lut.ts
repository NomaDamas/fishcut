import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveLutFile } from "@fishcut/core/capcut/lut-files";
import {
	MAX_CUBE_BYTES as maxBytes,
	parseCube,
} from "@fishcut/core/compositor";
import { apiError, badParams } from "./errors.ts";

const digest = (bytes: string | Buffer) =>
	createHash("sha256").update(bytes).digest("hex");

export function resolveLookup(
	dir: string | undefined,
	rel: string,
): string | undefined {
	if (!rel.startsWith("luts/")) return resolveLutFile(rel);
	if (!dir || !/^luts\/[a-f0-9]{64}\.cube$/.test(rel)) return;
	const file = join(dir, rel);
	try {
		if (!lstatSync(join(dir, "luts")).isDirectory()) return;
		const stat = lstatSync(file);
		if (
			stat.isFile() &&
			stat.size <= maxBytes &&
			rel === `luts/${digest(readFileSync(file))}.cube`
		)
			return file;
	} catch {
		return;
	}
}

export function importLookup(dir: string, cube: string): string {
	if (Buffer.byteLength(cube) > maxBytes)
		throw apiError(413, "body_too_large", "LUT exceeds 24 MiB");
	try {
		parseCube(cube);
	} catch (error) {
		throw badParams(String(error));
	}
	const rel = `luts/${digest(cube)}.cube`;
	const folder = join(dir, "luts");
	mkdirSync(folder, { recursive: true });
	if (!lstatSync(folder).isDirectory())
		throw badParams("Invalid project LUT directory");
	try {
		writeFileSync(join(dir, rel), cube, { flag: "wx" });
	} catch (error) {
		if (
			(error as NodeJS.ErrnoException).code !== "EEXIST" ||
			!resolveLookup(dir, rel)
		)
			throw error;
	}
	return rel;
}
