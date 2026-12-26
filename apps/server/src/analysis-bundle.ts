// The one way to a reference's 분석 묶음 (`analysis/references/<id>/rea-video/`). Jobs and readers take the folder from
// here, never by joining its path: a project from someone else can hold symbolic links in it, or ids that lead rea-video
// (and Fishcut, which names pictures by them) to files outside the project (#2539). What the folder may hold is
// `bundleFault` in packages/core/providers/reference/rea-bundle.ts.

import { lstatSync } from "node:fs";
import { join, relative } from "node:path";
import { livePidLock } from "@fishcut/core/pid-lock";
import {
	bundleFault,
	REA_VIDEO_ID,
	spelledOnDisk,
} from "@fishcut/core/providers";
import { apiError, badParams } from "./errors.ts";

/** Held while a job works on a 분석 묶음 (beside the folder, which an analysis replaces as a whole). */
export const bundleLock = (dir: string): string => `${dir}.lock`;

/**
 * Where an analysis puts the folder it makes: the levels are the project's own folders, spelled as here (on the Mac the
 * references `ref` and `REF` would share one), and whatever the last one held
 * goes. For everything that opens a file of the folder, use `analysisBundle`.
 */
export function bundleToReplace(
	projectDir: string,
	referenceId: string,
): string {
	let dir = projectDir;
	for (const name of ["analysis", "references", referenceId, REA_VIDEO_ID]) {
		const above = dir;
		dir = join(dir, name);
		const found = lstatSync(dir, { throwIfNoEntry: false });
		if (!found) continue;
		if (!found.isDirectory())
			throw badParams(
				`${relative(projectDir, dir)} is not an ordinary folder of the project (a symbolic link?); the 분석 묶음 must be in the project itself`,
			);
		if (!spelledOnDisk(above, name))
			throw badParams(
				`${relative(projectDir, dir)} is spelled another way on disk; rename the folder to just this`,
			);
	}
	return dir;
}

const refusal = (fault: string) =>
	`the 분석 묶음 cannot be used: ${fault}; run reference.analyze again`;

/** A 분석 묶음 named by its folder, once it is known to hold nothing that leads out of it. */
export function openBundle(dir: string): string {
	const fault = bundleFault(dir);
	if (!fault) return dir;
	if (livePidLock(bundleLock(dir)) !== undefined)
		throw apiError(
			409,
			"analysis_busy",
			"a job is writing this 분석 묶음; try again when it has ended",
			{ retryable: true },
		);
	throw badParams(refusal(fault));
}

/** The same in a worker, where an error is `code: message`: the folder can change while a job waits for its turn. */
export function openBundleInWorker(dir: string): string {
	const fault = bundleFault(dir);
	if (fault) throw new Error(`bad_params: ${refusal(fault)}`);
	return dir;
}

/** The 분석 묶음 of a reference, there or not. */
export const analysisBundle = (
	projectDir: string,
	referenceId: string,
): string => openBundle(bundleToReplace(projectDir, referenceId));
