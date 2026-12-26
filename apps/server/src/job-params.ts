// Shared daemon job checks for request fields, model selection, and project paths.
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Asset } from "@fishcut/core/document";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import {
	type Capability,
	languageRules,
	type ModelEntry,
	modelState,
	type ProviderSet,
} from "@fishcut/core/providers";
import { type ApiError, apiError, badParams } from "./errors.ts";
import { inside as insideFolder } from "./files.ts";
import type { Project } from "./project.ts";

export type P = { readonly [key: string]: Json };

export function only(params: P, known: readonly string[]): void {
	for (const key of Object.keys(params))
		if (!known.includes(key)) throw badParams(`unknown param "${key}"`);
}

export function str(params: P, key: string): string | undefined {
	const v = params[key];
	if (v === undefined) return undefined;
	if (typeof v !== "string" || v === "")
		throw badParams(`params.${key} must be a non-empty string`);
	return v;
}

export function modelIdParam(params: P, key = "model"): string | undefined {
	const id = params[key];
	if (id !== undefined && typeof id !== "string")
		throw badParams(`params.${key} must be a model id`);
	return id;
}

/** Captions and cut suggestions use the document language when the request omits it. */
export function recognitionLanguage(
	params: P,
	documentLanguage: string | undefined,
) {
	const language = params.language ?? documentLanguage ?? "ko";
	if (typeof language !== "string")
		throw badParams("params.language must be a language");
	try {
		languageRules(language);
	} catch {
		throw badParams(`language "${language}" has no speech rules (ko, en)`);
	}
	return language;
}

/** Look up the requested model or the catalog default for this language. */
export function catalogModel(
	set: ProviderSet,
	capability: string,
	language: string,
	id: string | undefined,
	missingDefault = `no default ${capability} model for ${language}`,
): ModelEntry {
	const model = set.catalog.pick(capability, language, id);
	if (!model)
		throw apiError(
			400,
			"unknown_model",
			id
				? `model "${id}" is not a ${capability} model in the catalog`
				: missingDefault,
		);
	return model;
}

export function requireJobProvider(
	set: ProviderSet,
	providerId: string,
	capability: string,
): void {
	try {
		set.registry.require(providerId, capability);
	} catch (error) {
		throw apiError(400, "unknown_provider", (error as Error).message);
	}
}

/**
 * A model the list calls `missing` (`modelState`) is refused before the job places or starts anything: the answer names
 * the command that fetches its files, and the screen draws 모델 받기 from `details` (#1666).
 */
export function requireModelFiles(set: ProviderSet, model: ModelEntry): void {
	if (modelState(set, model) !== "missing") return;
	throw apiError(
		400,
		"model_missing",
		`${model.label} 모델이 이 기기에 없습니다. 모델을 받은 뒤 다시 시도하세요`,
		{
			next: ["models", "download", model.id, "--wait"],
			details: { model: model.id, provider: model.served_by },
		},
	);
}

/** Select a named or default model and check its provider and its files. */
export function pickModel(
	set: ProviderSet,
	capability: Capability,
	id: string | undefined,
	language = "ko",
): ModelEntry {
	const model = catalogModel(
		set,
		capability,
		language,
		id,
		`no default ${capability} model`,
	);
	requireJobProvider(set, model.served_by, capability);
	requireModelFiles(set, model);
	return model;
}

/** `params.at_us`: a non-negative integer, 0 when absent. */
export function atUs(params: P): number {
	const at = params.at_us ?? 0;
	if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0)
		throw badParams("params.at_us must be a non-negative integer");
	return at;
}

/** A portable path inside the project folder, as an absolute path. */
export function inside(project: Project, path: string, what: string): string {
	if (!isPortablePath(path))
		throw badParams(
			`params.${what} must be a portable path relative to the project folder`,
		);
	const file = resolve(project.dir, path);
	const rel = relative(project.dir, file);
	if (rel === "" || rel.startsWith(`..${sep}`) || isAbsolute(rel))
		throw badParams(`params.${what} leaves the project folder`);
	return file;
}

/**
 * The file of an asset kept in the project folder and its sha256, else 404 `media_unavailable` (`what` names the asset
 * kind in the message).
 */
export function assetFile(
	project: Pick<Project, "dir">,
	asset: Asset,
	what = "asset",
): { file: string; sha256: string } {
	const source = asset.source;
	const file =
		source?.root === "project"
			? insideFolder(project.dir, source.path)
			: undefined;
	if (!source || !file || !existsSync(file))
		throw apiError(
			404,
			"media_unavailable",
			`the file of ${what} "${asset.id}" is not in the project folder`,
		);
	return { file, sha256: source.sha256 };
}

/** The 422 for a placeholder batch the document refuses: "cannot place the <what>", the document's errors in `details`. */
export function placeholderRefused(what: string, errors: unknown): ApiError {
	return apiError(422, "batch_rejected", `cannot place the ${what}`, {
		details: errors as Json,
	});
}

/** `path` is `root` or inside it (both absolute). */
export function within(path: string, root: string): boolean {
	const rel = relative(root, path);
	return (
		rel === "" ||
		!(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
	);
}

/**
 * The real path of an existing `path` (symbolic links resolved), refused unless it stays inside the real project
 * folder: a link in the project must not lead the render to read or write elsewhere.
 */
export function realInside(
	project: Project,
	path: string,
	what: string,
): string {
	const real = realpathSync(path);
	if (!within(real, realpathSync(project.dir)))
		throw badParams(
			`${what} resolves outside the project folder (a symbolic link?)`,
		);
	return real;
}

/** The nearest folder of `path` that exists, checked with realInside (the output folder before it is made). */
export function outputInside(project: Project, path: string): void {
	let dir = dirname(path);
	while (!existsSync(dir) && dir !== dirname(dir)) dir = dirname(dir);
	realInside(project, dir, "the output folder");
}
