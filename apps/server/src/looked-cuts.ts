// 살펴본 컷 (glossary, #2542): the pictures of a reference's 컷 the agent of an 분석 프로젝트 was given, shown to the person
// in the conversation. The journal keeps no picture (pi-pictures.ts), only the paths the reference tools answered with;
// from those come the numbers of the cuts. The picture itself is read from the 분석 묶음 when the screen asks for it, by
// the number of the cut and never by a path.
import { relative } from "node:path";
import { findAsset, REFERENCE_KIND } from "@fishcut/core/document";
import type { PiLookedCut } from "@fishcut/core/protocol";
import { guessOf, readCut } from "@fishcut/core/providers";
import { CUT_KINDS } from "@fishcut/core/templates/reference-template";
import { analysisBundle } from "./analysis-bundle.ts";
import { ApiError, apiError } from "./errors.ts";
import { FILE_CSP } from "./files.ts";
import {
	MAX_PICTURE_BYTES,
	pictureType,
	REFERENCE_TOOLS,
} from "./pi-reference-tools.ts";
import { PlainFileError, plainFile, readPlainFile } from "./plain-file.ts";
import type { Project } from "./project.ts";
import { referenceRecord } from "./reference-record.ts";

/** One 컷 a tool answered with, as the journal gives it. */
export interface LookedCut {
	readonly reference_id: string;
	/** `index` of the cut in the 분석 기록. */
	readonly cut: number;
}

// rea-video names the pictures of a cut by its number: shot_007.jpg (frames of it on one sheet), shot_007_first.jpg, ...
const PICTURE_OF_CUT = /^shots\/shot_(\d{3,5})(?:_[a-z0-9_]+)?\.(?:jpe?g|png)$/;
const firstFrame = (cut: number) =>
	`shots/shot_${String(cut).padStart(3, "0")}_first.jpg`;

/** The cuts whose pictures one tool result carried. `details` is a line of a file on disk, so nothing in it is certain. */
export function cutsInResult(toolName: string, details: unknown): LookedCut[] {
	if (!REFERENCE_TOOLS.has(toolName)) return [];
	const { reference_id, pictures } = (details ?? {}) as Record<string, unknown>;
	if (typeof reference_id !== "string" || !Array.isArray(pictures)) return [];
	const cuts = pictures.flatMap((picture) => {
		// reference_look says the size of each picture too
		const path = typeof picture === "string" ? picture : picture?.path;
		const cut = Number(PICTURE_OF_CUT.exec(String(path))?.[1]);
		return cut > 0 ? [cut] : [];
	});
	return [...new Set(cuts)].map((cut) => ({ reference_id, cut }));
}

type Labels = ReadonlyMap<number, string>;
const known = new WeakMap<
	object,
	Map<string, { readonly stamp: string; readonly labels: Labels }>
>();

/**
 * 제작 방식 of each cut, read as the 레퍼런스 템플릿's cut table reads it (`readCut`); a cut somebody looked at without
 * settling it has none. A running conversation is read every second, the record only when it changed.
 */
function labelsOf(
	project: Pick<Project, "doc" | "dir">,
	referenceId: string,
): Labels {
	try {
		const { stat } = plainFile(
			project.dir,
			`analysis/references/${referenceId}/rea-video/breakdown.json`,
		);
		const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
		const read = known.get(project) ?? new Map();
		known.set(project, read);
		const last = read.get(referenceId);
		if (last?.stamp === stamp) return last.labels;
		const labels = new Map(
			referenceRecord(project, referenceId).record.shots.flatMap((shot) => {
				const kind = CUT_KINDS.get(readCut(shot).kind ?? "");
				return kind && guessOf(shot) !== "unsettled"
					? [[shot.index, kind.label] as const]
					: [];
			}),
		);
		read.set(referenceId, { stamp, labels });
		return labels;
	} catch (error) {
		// without a record that can be read a cut has its number only
		if (error instanceof ApiError || error instanceof PlainFileError)
			return new Map();
		throw error;
	}
}

/** What the screen shows of them, each cut once, in the order they were first looked at. */
export function lookedCuts(
	project: Pick<Project, "doc" | "dir" | "id">,
	looked: readonly LookedCut[],
): PiLookedCut[] {
	const shown = new Map<string, PiLookedCut>();
	for (const { reference_id, cut } of looked) {
		const url = `/api/projects/${encodeURIComponent(project.id)}/references/${encodeURIComponent(reference_id)}/cuts/${cut}`;
		if (shown.has(url)) continue;
		shown.set(url, {
			cut,
			url,
			label: labelsOf(project, reference_id).get(cut) ?? null,
		});
	}
	return [...shown.values()];
}

/** `GET /api/projects/:id/references/:ref/cuts/:cut`: the first frame of one cut. */
export function cutPictureResponse(
	project: Pick<Project, "doc" | "dir">,
	referenceId: string,
	cut: string,
): Response {
	const none = () =>
		apiError(
			404,
			"not_found",
			"this reference's analysis has no picture of that cut",
		);
	if (
		!/^[1-9]\d{0,4}$/.test(cut) ||
		findAsset(project.doc, referenceId)?.kind !== REFERENCE_KIND
	)
		throw none();
	const bundle = relative(
		project.dir,
		analysisBundle(project.dir, referenceId),
	);
	let bytes: Buffer;
	try {
		bytes = readPlainFile(
			project.dir,
			`${bundle}/${firstFrame(Number(cut))}`,
			MAX_PICTURE_BYTES,
		);
	} catch (error) {
		if (error instanceof PlainFileError) throw none();
		throw error;
	}
	const type = pictureType(bytes);
	if (!type) throw none();
	return new Response(new Uint8Array(bytes), {
		headers: {
			"content-type": type,
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"content-security-policy": FILE_CSP,
		},
	});
}
