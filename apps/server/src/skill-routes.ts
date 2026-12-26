import { cliAdvice, programCliName } from "@fishcut/core/addons";
import type { Json } from "@fishcut/core/kernel";
import { validName as validSkillName } from "@fishcut/core/skill-file";
import {
	FRAMES,
	frameAspects,
	frameSteps,
	STYLES,
	type Style,
	setSkillTemplates,
	startsComposition,
	styleFrames,
} from "@fishcut/core/templates";
import {
	bundledAssetMatcher,
	bundledSkillNames,
	deletedBundledFrames,
	restoreBundledSkill,
	retiredBundledFrames,
} from "./bundled-skills.ts";
import { apiError, safeDiagnostic } from "./errors.ts";
import { remoteForbidden } from "./remote-access.ts";
import type { RouteContext } from "./route-context.ts";
import { ok, optString, readBody } from "./route-io.ts";
import { type InstalledSkill, installSkill } from "./skill-install.ts";
import {
	changeSkill,
	skillDetail,
	skillDirectory,
} from "./skill-management.ts";
import { skillPosterResponse, skillPosters } from "./skill-posters.ts";
import { readSkills } from "./skills.ts";

let loadedSkills: ReturnType<typeof readSkills> | undefined;
let skillRevision = "";

/** Refresh the daemon-owned skill catalog and make its template data available to the planner. */
export function refreshSkillTemplates(dataDir: string) {
	const catalog = readSkills(dataDir);
	if (catalog !== loadedSkills) {
		setSkillTemplates(catalog.templates);
		loadedSkills = catalog;
		skillRevision = new Bun.CryptoHasher("sha256")
			.update(JSON.stringify(catalog.templates))
			.digest("hex");
	}
	return catalog;
}

/** Every installed skill for the app's own lists: where it came from and the posters it brings itself. */
function managedSkills(
	dataDir: string,
	installed: ReturnType<typeof readSkills>["installed"],
) {
	const bundled = bundledSkillNames(dataDir);
	const isBundledAsset = bundledAssetMatcher(dataDir);
	return installed.map((row) => ({
		...row,
		bundled: bundled.has(row.name),
		posters: skillPosters(dataDir, row.name, row.styles, isBundledAsset),
	}));
}

function requestedSkillName(raw: string | null | undefined): string {
	if (!raw || !validSkillName(raw))
		throw apiError(400, "bad_params", "A valid skill name is required.");
	return raw.normalize("NFKC");
}

const same = (method: string, parts: readonly string[], expected: string[]) =>
	method === expected[0] &&
	parts.length === expected.length - 1 &&
	expected.slice(1).every((part, i) => part === "*" || part === parts[i]);

/** Skill catalog and template endpoints, kept together because they share one refresh and revision cache. */
export async function skillRoute(
	req: Request,
	ctx: RouteContext,
	parts: readonly string[],
	local: boolean,
	remote: boolean,
	thisComputer: boolean,
): Promise<Response | undefined> {
	const url = new URL(req.url);
	const method = req.method;
	if (same(method, parts, ["GET", "api", "skills", "directory"])) {
		if (!local || remote)
			throw apiError(
				403,
				"socket_only",
				"Look up a skill folder through the Unix socket.",
			);
		const name = requestedSkillName(url.searchParams.get("name"));
		return ok({ name, path: skillDirectory(ctx.jobs.dataDir, name) });
	}
	if (
		same(method, parts, ["GET", "api", "skills"]) ||
		same(method, parts, ["GET", "api", "skills", "manage"]) ||
		same(method, parts, ["GET", "api", "skills", "detail"]) ||
		same(method, parts, ["GET", "api", "skills", "poster"])
	) {
		if (remote || !thisComputer) throw remoteForbidden("skills");
		if (parts[2] === "poster")
			return skillPosterResponse(
				ctx.jobs.dataDir,
				requestedSkillName(url.searchParams.get("name")),
				url.searchParams.get("style") ?? "",
			);
		if (parts[2] === "detail") {
			const name = requestedSkillName(url.searchParams.get("name"));
			return ok(skillDetail(ctx.jobs.dataDir, name));
		}
		const { skills, diagnostics, installed } = refreshSkillTemplates(
			ctx.jobs.dataDir,
		);
		const notices = retiredBundledFrames(ctx.jobs.dataDir).map((name) => ({
			name,
			message:
				"The app no longer ships this default skill. The untouched copy stays; remove its folder to drop it.",
			notice: true,
		}));
		const deleted = deletedBundledFrames(ctx.jobs.dataDir).map((name) => ({
			name,
			message: `This default skill was deleted. Restore it with: ${cliAdvice(`${programCliName()} skills restore ${name}`)}`,
			notice: true,
			restorable: true,
		}));
		return ok({
			skills:
				parts[2] === "manage"
					? managedSkills(ctx.jobs.dataDir, installed)
					: skills,
			diagnostics: [...diagnostics, ...notices, ...deleted],
		} as unknown as { [key: string]: Json });
	}
	if (
		same(method, parts, ["POST", "api", "skills", "enable"]) ||
		same(method, parts, ["POST", "api", "skills", "disable"]) ||
		same(method, parts, ["POST", "api", "skills", "remove"])
	) {
		if (!local || remote)
			throw apiError(
				403,
				"socket_only",
				"Manage installed skills through the Unix socket.",
			);
		const name = requestedSkillName(optString(await readBody(req), "name"));
		const result = changeSkill(
			ctx.jobs.dataDir,
			name,
			parts[2] as "enable" | "disable" | "remove",
		);
		refreshSkillTemplates(ctx.jobs.dataDir);
		return ok({ ...result });
	}
	if (same(method, parts, ["POST", "api", "skills", "restore"])) {
		if (!local || remote)
			throw apiError(
				403,
				"socket_only",
				`a skill is only restored on the Unix socket (\`${programCliName()} skills restore\`)`,
			);
		const name = optString(await readBody(req), "name");
		if (!name)
			throw apiError(400, "bad_params", '"name" must be a default skill name');
		try {
			restoreBundledSkill(ctx.jobs.dataDir, name);
		} catch (error) {
			throw apiError(422, "skill_invalid", (error as Error).message, {
				next: ["skills", "list"],
			});
		}
		const restored = refreshSkillTemplates(ctx.jobs.dataDir).skills.find(
			(skill) => skill.name === name,
		);
		return ok({ name, description: restored?.description ?? "" });
	}
	if (same(method, parts, ["POST", "api", "skills", "install"])) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				`a skill is only installed on the Unix socket (\`${programCliName()} skills install\`)`,
			);
		const body = await readBody(req);
		const folder = optString(body, "folder");
		if (!folder?.startsWith("/"))
			throw apiError(400, "bad_params", '"folder" must be an absolute path');
		if (
			body.allow_renderer !== undefined &&
			typeof body.allow_renderer !== "boolean"
		)
			throw apiError(400, "bad_params", '"allow_renderer" must be a boolean');
		return ok({
			...installSkillFolder(
				ctx,
				folder,
				body.require_folder_name !== false,
				body.allow_renderer === true,
			),
		});
	}
	if (same(method, parts, ["GET", "api", "templates"])) {
		const catalog = refreshSkillTemplates(ctx.jobs.dataDir);
		return ok({
			...(thisComputer && !remote && url.searchParams.get("skills") === "1"
				? { skill_templates: catalog.templates, skill_revision: skillRevision }
				: {}),
			frames: FRAMES.map((f) => ({
				id: f.id,
				label: f.label,
				summary: f.summary,
				aspects: frameAspects(f),
				composition:
					f.composition && startsComposition(f)
						? { dir: f.composition.dir, entry: f.composition.entry }
						: null,
				steps: frameSteps(f),
			})),
			styles: STYLES.map((f) => ({
				id: f.id,
				label: f.label,
				summary: f.summary,
				frame: f.frame,
				frames: styleFrames(f),
			})),
		} as unknown as { [key: string]: Json });
	}
	return undefined;
}

type InstallContext = Pick<RouteContext, "jobs" | "analysis" | "projects">;

/**
 * Installs one skill folder: the copy in the data folder, the catalog the planner reads, and its name on the
 * 분석 프로젝트 of the video it was made from. `skills install` and 「템플릿 만들기」 (#2542) both end here.
 */
export function installSkillFolder(
	ctx: InstallContext,
	folder: string,
	requireFolderName = true,
	allowRenderer = false,
): InstalledSkill {
	let installed: InstalledSkill;
	try {
		installed = installSkill(
			ctx.jobs.dataDir,
			folder,
			requireFolderName,
			allowRenderer,
		);
	} catch (error) {
		throw apiError(422, "skill_invalid", (error as Error).message, {
			next: ["skills", "list"],
		});
	}
	const catalog = refreshSkillTemplates(ctx.jobs.dataDir);
	recordAnalysisSkill(ctx, installed.name, catalog.templates.styles);
	return installed;
}

/**
 * A template skill made from a video (`style.source_video`) names itself on the 분석 프로젝트 of that video (#2541).
 * The skill is installed either way: a record that fails is only logged.
 */
function recordAnalysisSkill(
	ctx: InstallContext,
	name: string,
	styles: readonly Style[],
): void {
	try {
		ctx.analysis.recordSkill(
			styles.flatMap((s) =>
				s.frame === name && s.source_video ? [s.source_video] : [],
			),
			name,
			(id) => ctx.projects.list().find((p) => p.id === id)?.doc,
		);
	} catch (error) {
		console.error("the analysis project could not record the installed skill", {
			error: safeDiagnostic(error),
		});
	}
}
