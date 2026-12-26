// The 분석 기록 of one reference as the daemon's callers read it (#1423): the route, the 구성 제안 and the
// 「템플릿 만들기」 that follows it (#2542). Reads only.
import { type Asset, findAsset, REFERENCE_KIND } from "@fishcut/core/document";
import {
	type AnalysisRecord,
	readAnalysisRecord,
} from "@fishcut/core/providers";
import { analysisBundle } from "./analysis-bundle.ts";
import { ApiError, apiError } from "./errors.ts";
import type { Project } from "./project.ts";

/** The reference `id` and the typed reading of its rea-video 분석 묶음; an `ApiError` when either is not there. */
export function referenceRecord(
	project: Pick<Project, "doc" | "dir">,
	id: string,
): { readonly asset: Asset; readonly record: AnalysisRecord } {
	const asset = findAsset(project.doc, id);
	if (asset?.kind !== REFERENCE_KIND)
		throw apiError(404, "not_found", `reference "${id}" does not exist`);
	let record: AnalysisRecord | undefined;
	try {
		record = readAnalysisRecord(analysisBundle(project.dir, id));
	} catch (error) {
		// a job is writing it: the same request can succeed later
		if (error instanceof ApiError && error.status === 409) throw error;
		throw apiError(
			422,
			"bad_analysis_bundle",
			`the 분석 묶음 of ${id} cannot be read: ${(error as Error).message}`,
			{ next: ["reference", "analyze", id] },
		);
	}
	if (!record)
		throw apiError(
			404,
			"not_analyzed",
			`reference "${id}" has no rea-video 분석 묶음; run reference analyze ${id} with params {"model":"rea-video-analysis"}`,
			{ next: ["reference", "analyze", id] },
		);
	return { asset, record };
}
