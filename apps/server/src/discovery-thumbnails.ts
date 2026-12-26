// 후보 썸네일 files (glossary): the picture a person or agent gave `discover import --thumbnail` for an Instagram or
// TikTok candidate, or the one the daemon fetched itself for a card (#2229, thumbnail-fetcher.ts). Those platforms'
// own picture servers are outside the page's image policy (DISCOVERY_THUMBNAIL_ORIGINS)
// and their addresses expire, so the daemon holds the picture itself, in `<data>/discovery-thumbnails/`, and serves it
// from the page's own origin. The daemon alone names the files: `<32 hex of the bytes' SHA-256>.<png|jpg|webp>`, so a
// path or name from a client never reaches the disk, the same picture is one file, and a file is never rewritten.
// Which files stay is not decided here: the discovery store keeps a file while a candidate names it and `sweep` deletes
// the rest (a candidate that expired, was released with its account or lost its picture, a batch that failed, a store
// moved aside).
import { createHash } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import {
	DISCOVERY_THUMBNAIL_FILE,
	DISCOVERY_THUMBNAIL_MAX_BYTES,
	type DiscoveryThumbnailExtension,
	sniffDiscoveryThumbnail,
} from "@fishcut/core/discovery";
import { badParams } from "./errors.ts";
import { clientPath } from "./paths.ts";
import { atomicWriteFile } from "./storage.ts";

/** A picture that has been read and checked but not yet written. */
export interface PreparedThumbnail {
	/** The file name the picture will have (`DISCOVERY_THUMBNAIL_FILE`). */
	readonly name: string;
	readonly bytes: Uint8Array;
}

export class DiscoveryThumbnails {
	/** `<data>/discovery-thumbnails`. */
	readonly dir: string;

	constructor(dataDir: string) {
		this.dir = join(dataDir, "discovery-thumbnails");
	}

	/**
	 * Reads the file a client named (an absolute path or `~/...`, on this computer) and checks it is a picture of a kind
	 * the page shows: PNG, JPEG or WebP by its first bytes, not empty, at most DISCOVERY_THUMBNAIL_MAX_BYTES. Writes
	 * nothing, so a batch can read every picture before it keeps any.
	 */
	read(path: string): PreparedThumbnail {
		const file = clientPath(path);
		let real: string;
		try {
			real = realpathSync(file);
		} catch {
			throw badParams(`thumbnail ${file} does not exist`);
		}
		const info = statSync(real);
		if (!info.isFile()) throw badParams(`thumbnail ${file} is not a file`);
		if (info.size === 0 || info.size > DISCOVERY_THUMBNAIL_MAX_BYTES)
			throw badParams(
				`thumbnail must be a picture of 1 to ${DISCOVERY_THUMBNAIL_MAX_BYTES} bytes (this one is ${info.size})`,
			);
		const bytes = new Uint8Array(readFileSync(real));
		const kind = sniffDiscoveryThumbnail(bytes);
		if (!kind) throw badParams("thumbnail must be a PNG, JPEG or WebP picture");
		const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
		return { name: `${hash}.${kind}`, bytes };
	}

	/** A picture the daemon fetched itself (#2229), named by its bytes the way a picture it read from a file is. */
	prepared(
		bytes: Uint8Array,
		kind: DiscoveryThumbnailExtension,
	): PreparedThumbnail {
		const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
		return { name: `${hash}.${kind}`, bytes };
	}

	/** Keeps a picture (atomically, readable by this user only). The same name is the same bytes, so a second write is a no-op. */
	write(picture: PreparedThumbnail): void {
		const path = join(this.dir, picture.name);
		if (!existsSync(path)) atomicWriteFile(path, picture.bytes, 0o600);
	}

	/** The path of a stored picture, or undefined for a name that is not one of ours or a file that is gone. */
	fileOf(name: string): string | undefined {
		if (!DISCOVERY_THUMBNAIL_FILE.test(name)) return undefined;
		const path = join(this.dir, name);
		try {
			return statSync(path).isFile() ? path : undefined;
		} catch {
			return undefined;
		}
	}

	/** Deletes every file whose name is not in `keep` (and any half-written temporary file). Nothing else is touched. */
	sweep(keep: ReadonlySet<string>): void {
		let names: string[];
		try {
			names = readdirSync(this.dir);
		} catch {
			return;
		}
		for (const name of names) {
			if (keep.has(name)) continue;
			try {
				rmSync(join(this.dir, name), { force: true });
			} catch {
				// not a file of ours (a folder someone made): left alone
			}
		}
	}
}
