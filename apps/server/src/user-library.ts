// 내 라이브러리 (glossary, #1225): the sounds this machine took for itself, in the daemon data folder rather than the
// checkout, so they stay across checkouts and app updates and are never in git. It has the shared library's layout
// (packages/core/library/README.md): `<data>/library/audio/index.jsonl`, one row per sound, rows naming their files
// relative to `<data>/library`. library.ts lists it after the shared indexes, so a shared id always wins.
// A row may carry the file's 출처 기록 (`record`, document/source-record.ts) and its `sha256`; an import of the same
// bytes then keeps that record (edit-routes.ts), so a library sound placed on the timeline still credits its author.
//
// 기본 소리 묶음 (#1225) is written here by the job `library.install_starter` (starter-sounds.ts). Whether the person
// answered the one-time question is `<data>/library/starter.json` ({answer: "installed"|"declined", at}).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceRecordOf } from "@fishcut/core/document";
import type { Json, SourceRecord } from "@fishcut/core/kernel";
import { atomicWriteFile } from "./storage.ts";

/** `<data>/library`: the root its index rows are relative to. */
export const userLibraryRoot = (dataDir: string): string =>
	join(dataDir, "library");

/** `<data>/library/audio`: the folder holding index.jsonl (a library audio folder, as library.ts reads one). */
export const userLibraryAudio = (dataDir: string): string =>
	join(userLibraryRoot(dataDir), "audio");

export interface UserLibraryRow {
	readonly id: string;
	readonly kind: "sfx" | "bgm";
	readonly name: string;
	/** Relative to the library root: `audio/starter/<file>`. */
	readonly path: string;
	readonly artist: string;
	/** Seconds, as the shared index writes it. */
	readonly duration: number;
	readonly use_for: readonly string[];
	readonly tier: string;
	readonly license: string;
	readonly sha256: string;
	readonly record?: SourceRecord;
}

export function readUserLibrary(dataDir: string): UserLibraryRow[] {
	const file = join(userLibraryAudio(dataDir), "index.jsonl");
	if (!existsSync(file)) return [];
	const out: UserLibraryRow[] = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const row = JSON.parse(line) as UserLibraryRow;
			if (typeof row?.id === "string") out.push(row);
		} catch {
			// a broken line names nothing
		}
	}
	return out;
}

/** Add or replace rows by id, keeping the others in their order; written in one atomic step. */
export function writeUserLibraryRows(
	dataDir: string,
	rows: readonly UserLibraryRow[],
): void {
	const next = new Map(readUserLibrary(dataDir).map((r) => [r.id, r]));
	for (const r of rows) next.set(r.id, r);
	atomicWriteFile(
		join(userLibraryAudio(dataDir), "index.jsonl"),
		[...next.values()].map((r) => `${JSON.stringify(r)}\n`).join(""),
	);
}

/**
 * The 출처 기록 of a 내 라이브러리 sound with these bytes, or undefined. Only a complete record counts (the same check
 * the credits use), so a hand-edited row never puts a half record into a document.
 */
export function userLibraryRecord(
	dataDir: string,
	sha256: string,
): SourceRecord | undefined {
	for (const row of readUserLibrary(dataDir)) {
		if (row.sha256 !== sha256 || !row.record) continue;
		const record = sourceRecordOf({
			id: "a",
			kind: "audio",
			name: row.name,
			props: {},
			provenance: {
				provider: "library",
				recipe_hash: sha256,
				params: row.record as unknown as { [key: string]: Json },
			},
		});
		if (record) return record;
	}
	return undefined;
}

export type StarterAnswer = "installed" | "declined";

export function readStarterAnswer(dataDir: string): StarterAnswer | null {
	try {
		const raw = JSON.parse(
			readFileSync(join(userLibraryRoot(dataDir), "starter.json"), "utf8"),
		) as { answer?: unknown };
		return raw.answer === "installed" || raw.answer === "declined"
			? raw.answer
			: null;
	} catch {
		return null;
	}
}

export function writeStarterAnswer(
	dataDir: string,
	answer: StarterAnswer,
	now: Date = new Date(),
): void {
	atomicWriteFile(
		join(userLibraryRoot(dataDir), "starter.json"),
		`${JSON.stringify({ answer, at: now.toISOString() })}\n`,
	);
}
