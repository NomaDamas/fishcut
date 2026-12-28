// Adds a standalone CapCut video effect from a saved 9.8 effect and the matching local bundle (#1424).
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	DraftReadError,
	readDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import { asObj, type Obj } from "@fishcut/core/capcut/mapping";
import type {
	VideoEffectParameter,
	VideoEffectSeed,
} from "@fishcut/core/capcut/new-entries";
import {
	EffectDraftError,
	effectTimeline,
	savedVideoEffects,
	timelineIdCounts,
} from "@fishcut/core/capcut/video-effect";
import { CliFailure, capcutFailure } from "../client.ts";
import { addCommands } from "./add.ts";
import {
	applyEdit,
	type EditFlags,
	type EditResult,
	userPath,
} from "./engine.ts";
import { parseTime } from "./units.ts";

interface EffectAddArgs {
	readonly resource?: string | undefined;
	readonly donor?: string | undefined;
	readonly at?: string | undefined;
	readonly duration?: string | undefined;
	readonly track?: string | undefined;
}

const token = /^[0-9A-Za-z_-]+$/;
function fail(
	code: "usage" | "not_found" | "bad_request" | "needs_mapping",
	message: string,
): never {
	throw capcutFailure(code, `capcut effect add: ${message}`);
}
const finite = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);

function cacheRoots(): string[] {
	const roots = defaultCacheRoots();
	if (process.env.FISHCUT_CAPCUT_CACHE_ROOTS?.split(":").some(Boolean))
		return roots;
	return [
		...roots,
		join(
			homedir(),
			"Library/Containers/com.lemon.lvoverseas/Data/Movies/CapCut/User Data",
		),
	];
}

function cacheDirectory(path: string): string | undefined {
	try {
		return statSync(path).isDirectory() ? realpathSync(path) : undefined;
	} catch {
		return undefined;
	}
}

function localBundle(path: string, resource: string, roots: readonly string[]) {
	if (!isAbsolute(path))
		return fail("bad_request", "the saved effect has an invalid cache path");
	if (/\/Cache\/artistEffect\//.test(path))
		return fail(
			"needs_mapping",
			"artistEffect bundles use a different cache layout",
		);
	const actual = cacheDirectory(path);
	for (const root of roots) {
		const realRoot = cacheDirectory(root);
		if (!realRoot) continue;
		const cache = join(realRoot, "Cache/effect");
		const lexicalCache = join(resolve(root), "Cache/effect");
		const [id, child, ...rest] = relative(
			path.startsWith(`${cache}${sep}`) ? cache : lexicalCache,
			path,
		).split(sep);
		if (id !== resource || !child || !token.test(child) || rest.length !== 0)
			continue;
		const bundle = join(cache, id, child);
		if (actual === bundle) return bundle;
	}
	return fail(
		"not_found",
		"not-supported: the saved Cache/effect bundle for this resource is missing",
	);
}

function descriptor(bundle: string, file: string): Obj | undefined {
	try {
		const path = join(bundle, file);
		if (!lstatSync(path).isFile()) return undefined;
		return asObj(JSON.parse(readFileSync(path, "utf8")));
	} catch {
		return undefined;
	}
}

function checkDefaults(saved: unknown, bundle: string): VideoEffectParameter[] {
	const config = descriptor(bundle, "config.json");
	const links = asObj(config?.effect)?.Link;
	if (
		!Array.isArray(links) ||
		links.length === 0 ||
		links.some((item) => {
			const path = asObj(item)?.path;
			if (typeof path !== "string" || !path || isAbsolute(path)) return true;
			const linked = resolve(bundle, path);
			if (!linked.startsWith(`${bundle}${sep}`)) return true;
			try {
				const target = lstatSync(linked);
				return (
					realpathSync(linked) !== linked ||
					(!target.isFile() && !target.isDirectory())
				);
			} catch {
				return true;
			}
		})
	)
		fail("bad_request", "the cache bundle has missing or invalid effect files");
	const extra = descriptor(bundle, "extra.json");
	const known = asObj(extra?.setting)?.effect_adjust_params;
	if (
		!Array.isArray(known) ||
		!Array.isArray(saved) ||
		known.length !== saved.length
	)
		fail(
			"bad_request",
			"the cache descriptors do not match the saved effect parameters",
		);
	const defaults = new Map<string, number>();
	const params: VideoEffectParameter[] = [];
	for (const value of known) {
		const param = asObj(value);
		const name = param?.effect_key;
		const defaultValue = param?.default;
		if (
			typeof name !== "string" ||
			name === "" ||
			defaults.has(name) ||
			!finite(defaultValue)
		)
			fail("bad_request", "the cache has invalid or duplicate effect defaults");
		defaults.set(name, defaultValue);
	}
	for (const value of saved) {
		const param = asObj(value);
		const name = param?.name;
		const expected = typeof name === "string" ? defaults.get(name) : undefined;
		const savedDefault = param?.default_value;
		const savedValue = param?.value;
		if (
			typeof name !== "string" ||
			expected === undefined ||
			!finite(savedDefault) ||
			(savedDefault !== expected && savedDefault !== Math.fround(expected)) ||
			savedValue !== savedDefault
		)
			fail(
				"bad_request",
				"the saved effect parameters do not match the cache defaults",
			);
		defaults.delete(name);
		params.push({ name, default_value: savedDefault, value: savedValue });
	}
	return params;
}

function readSavedEffect(
	info: ReturnType<typeof effectTimeline>,
	resource: string,
	roots: readonly string[],
): VideoEffectSeed {
	const candidates = savedVideoEffects(info, resource);
	if (candidates.length === 0) {
		if (
			!roots.some((root) =>
				cacheDirectory(join(root, "Cache/effect", resource)),
			)
		)
			return fail(
				"not_found",
				"not-supported: the resource is not in the local CapCut effect cache",
			);
		return fail(
			"needs_mapping",
			"the cache alone does not supply the saved draft fields; add the effect in CapCut first or pass --donor <draft>",
		);
	}
	const seeds = new Map<string, VideoEffectSeed>();
	let problem: CliFailure | undefined;
	for (const candidate of candidates) {
		try {
			const path = localBundle(candidate.path, resource, roots);
			const params = checkDefaults(candidate.adjustParams, path);
			if (!seeds.has(path))
				seeds.set(path, {
					entry: "video_effect",
					resource,
					path,
					name: candidate.name,
					categoryId: candidate.categoryId,
					categoryName: candidate.categoryName,
					params,
				});
		} catch (error) {
			if (!(error instanceof CliFailure)) throw error;
			problem ??= error;
		}
	}
	if (seeds.size > 1)
		return fail(
			"bad_request",
			"the saved effect matches multiple compatible cache bundles",
		);
	for (const seed of seeds.values()) return seed;
	if (problem) throw problem;
	return fail("bad_request", "no saved candidate matches a local cache bundle");
}

export function runEffectAdd(
	draftInput: string,
	args: EffectAddArgs,
	flags: EditFlags,
): Promise<EditResult> {
	const resource = args.resource;
	if (!resource || !token.test(resource))
		return fail("usage", "--resource requires a cache resource id");
	if (args.at === undefined) return fail("usage", "--at <time> is required");
	if (args.duration === undefined)
		return fail("usage", "--duration <time> is required");
	const atUs = parseTime(args.at, "--at");
	const durationUs = parseTime(args.duration, "--duration");
	if (atUs < 0 || durationUs <= 0 || !Number.isSafeInteger(atUs + durationUs))
		return fail(
			"usage",
			"the effect needs a nonnegative start and a positive duration within the timeline's time range",
		);
	const roots = cacheRoots();
	let donor: VideoEffectSeed | undefined;
	if (args.donor !== undefined) {
		const path = userPath(args.donor, flags.cwd);
		try {
			donor = readSavedEffect(
				effectTimeline(readDraftFolder(path), "donor"),
				resource,
				roots,
			);
		} catch (e) {
			if (e instanceof DraftReadError) return fail("bad_request", e.message);
			if (e instanceof EffectDraftError) return fail(e.code, e.message);
			throw e;
		}
	}
	return applyEdit(
		draftInput,
		(doc, { draft }) => {
			let info: ReturnType<typeof effectTimeline>;
			let seed: VideoEffectSeed;
			try {
				info = effectTimeline(draft, "target");
				seed = donor ?? readSavedEffect(info, resource, roots);
			} catch (e) {
				if (e instanceof EffectDraftError) return fail(e.code, e.message);
				throw e;
			}
			const add = addCommands(doc, {
				name: "effect add",
				seed,
				idSeed: `${resource}|${atUs}|${durationUs}|${args.track ?? "new"}`,
				reservedIds: new Set(timelineIdCounts(info).keys()),
				atUs,
				durationUs,
				track: args.track,
			});
			return {
				name: "capcut effect add",
				commands: add.commands,
				warnings: [
					...add.warnings,
					"Fishcut preserves this video effect for CapCut and does not render it",
				],
			};
		},
		flags,
	);
}
