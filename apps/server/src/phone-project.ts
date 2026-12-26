import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { documentLutPaths } from "@fishcut/core/compositor";
import type { Json } from "@fishcut/core/kernel";
import { apiError, notFound } from "./errors.ts";
import { fontDirs } from "./export/fonts.ts";
import { fileResponse } from "./files.ts";
import type { Project } from "./project.ts";
import { resolveLookup } from "./project-lut.ts";
import { ok, parseBody, readCommands } from "./route-io.ts";
import { mediaResponse, sseResponse, textLayoutAnswer } from "./routes.ts";
import { pageFontPath, pageText } from "./text-layout.ts";

function object(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
const allowedParams: Record<string, readonly string[]> = {
	"segment.trim": ["segment_id", "edge", "to_us"],
	"segment.split": ["segment_id", "at_us", "new_id"],
	"segment.delete": ["segment_id"],
};
function allowedCommand(command: unknown): boolean {
	if (
		!object(command) ||
		Object.keys(command).some((k) => k !== "type" && k !== "params") ||
		typeof command.type !== "string" ||
		!Object.hasOwn(allowedParams, command.type) ||
		!object(command.params)
	)
		return false;
	const keys = allowedParams[command.type] ?? [];
	return Object.entries(command.params).every(
		([key, value]) =>
			keys.includes(key) &&
			(typeof value === "string" || Number.isSafeInteger(value)),
	);
}

export async function phoneProject(
	req: Request,
	project: Project,
	rest: string,
	dataDir: string,
	access: AbortSignal,
	stillAllowed: () => void,
	aiEnabled = false,
): Promise<Response> {
	const url = new URL(req.url);
	if (req.method === "GET") {
		if (!rest)
			return ok({
				ai_enabled: aiEnabled,
				project: {
					id: project.id,
					name: project.doc.name,
					revision: project.revision,
					base_revision: project.baseRevision,
				},
				doc: project.doc as unknown as Json,
			});
		if (rest === "/text-layout")
			return ok({
				revision: project.revision,
				families: [],
				library_families: [],
				...textLayoutAnswer(project, project.doc),
			});
		if (rest === "/events") {
			const controller = new AbortController();
			return sseResponse(
				new Request(req.url, {
					signal: AbortSignal.any([req.signal, controller.signal]),
				}),
				{
					event: "hello",
					data: { id: project.id, revision: project.revision },
				},
				(send) => {
					const revoked = () => {
						if (access.reason === "phone_permissions")
							send({ event: "phone_permissions", data: {} });
						if (access.reason === "revoked")
							send({ event: "revoked", data: {} });
						controller.abort();
					};
					access.addEventListener("abort", revoked, { once: true });
					const off = project.subscribe((e) => {
						if (
							["committed", "updated", "gesture_canceled", "closed"].includes(
								e.event,
							)
						)
							send(e);
					}, true);
					return () => {
						off();
						access.removeEventListener("abort", revoked);
					};
				},
			);
		}
		if (rest === "/luts/file") {
			const rel = url.searchParams.get("path") ?? "";
			const file = documentLutPaths(project.doc).includes(rel)
				? resolveLookup(project.dir, rel)
				: undefined;
			if (!file) throw notFound("This project colour lookup is unavailable.");
			return fileResponse(req, file);
		}
		const media = /^\/media\/([^/]+)$/.exec(rest);
		if (media) {
			const response = await mediaResponse(
				req,
				project,
				decodeURIComponent(media[1] ?? ""),
				join(dataDir, "cache", "derived"),
				url.searchParams.get("sound") === "1",
			);
			stillAllowed();
			return response;
		}
		if (rest.startsWith("/fonts/")) {
			const version = url.searchParams.get("v");
			const font = pageText(project, project.doc).fonts.find(
				(f) => pageFontPath(project.id, f) === url.pathname,
			);
			if (
				font &&
				fontDirs(project.dir).some(
					(dir) =>
						realpathSync(font.file) ===
							join(
								realpathSync(dirname(dir)),
								basename(dir),
								basename(font.file),
							) && dirname(font.file) === dir,
				)
			) {
				if (version !== null && version !== font.version)
					throw notFound("This font version is unavailable.");
				return fileResponse(req, font.file);
			}
		}
	}
	if (req.method === "POST" && rest === "/apply") {
		const body = await parseBody(req, 16 * 1024);
		const commands = Array.isArray(body.commands)
			? body.commands
			: [body.commands];
		if (
			!commands.length ||
			commands.length > 64 ||
			!commands.every(allowedCommand) ||
			Object.keys(body).some(
				(k) => !["commands", "label", "base_revision"].includes(k),
			) ||
			(body.label !== undefined && typeof body.label !== "string") ||
			(body.base_revision !== undefined &&
				typeof body.base_revision !== "string")
		)
			throw apiError(
				403,
				"phone_edit_forbidden",
				"Only trim, split and delete edits are available on this phone.",
			);
		const apply = async () => {
			stillAllowed();
			const result = project.apply({
				commands: readCommands(body),
				actor: "human",
				label: typeof body.label === "string" ? body.label : "휴대폰 편집",
				...(typeof body.base_revision === "string"
					? { baseRevision: body.base_revision }
					: {}),
			});
			if (!result.ok)
				throw apiError(
					422,
					"batch_rejected",
					"The project could not apply this edit.",
					{ details: result.errors as unknown as Json },
				);
			return ok({
				revision: project.revision,
				base_revision: project.baseRevision,
				dry_run: false,
				changed_ids: result.changed_ids as unknown as Json,
				changes: result.changes as unknown as Json,
				entry: (result.entry ?? null) as unknown as Json,
			});
		};
		return project.isDraft ? project.draftTurn(true, apply) : apply();
	}
	throw apiError(
		403,
		"phone_route_forbidden",
		"This action is unavailable on the phone.",
	);
}
