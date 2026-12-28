// Editing routes the screen needs beyond `apply`: gestures (one drag = one history entry over several requests)
// and media import (a file the person picked, uploaded into the project folder and probed). Kept apart from
// routes.ts so the basic-edit work and the job work do not edit the same file.
//
//   POST /api/projects/:id/gesture/begin   {label?, actor?}            -> {gesture_id}
//   POST /api/projects/:id/gesture/update  {gesture_id, commands}      -> {accepted, changed_ids, errors}
//   POST /api/projects/:id/gesture/commit  {gesture_id}                -> {entry, revision}
//   POST /api/projects/:id/gesture/cancel  {gesture_id}                -> {canceled}
//   POST /api/projects/:id/import?name=<file name>[&as=reference]   body: the file bytes -> {path, kind, asset, metadata}
//        `as=reference` takes a video only and describes it as a reference asset (glossary 레퍼런스, #904)

import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { STILL_DEFAULT_US } from "@fishcut/core/commands";
import { newId, REFERENCE_KIND } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { apiError, badRequest } from "./errors.ts";
import { libraryProvenance } from "./generated-asset.ts";
import {
	IMPORT_DIR,
	importName,
	phoneUploadName,
	placeImported,
	readUpload,
	receiveUpload,
	referenceAsset,
	uploadedAsset,
} from "./import-file.ts";
import type { Project } from "./project.ts";
import {
	ok,
	optString,
	readActor,
	readBody,
	readCommands,
} from "./route-io.ts";
import type { RouteContext } from "./routes.ts";

export async function editRoute(
	req: Request,
	ctx: RouteContext,
	project: Project,
	rest: readonly string[],
	local: boolean,
	remoteAccess?: () => void,
): Promise<Response | undefined> {
	if (req.method !== "POST") return undefined;
	if (rest.length === 2 && rest[0] === "gesture")
		return gestureRoute(req, project, rest[1] ?? "", local);
	// the remote address takes only the phone's guarded byte upload (a tailnet device the Mac allowed, remote-access.ts,
	// #2135, #2155): `remoteAccess` says it still may, and the page registers the asset itself with `apply`, so it is
	// not registered here
	if (rest.length === 1 && rest[0] === "import")
		return importRoute(req, ctx, project, undefined, remoteAccess);
	return undefined;
}

function gestureId(body: { readonly [key: string]: Json }): string {
	const id = optString(body, "gesture_id");
	if (!id) throw badRequest('"gesture_id" is required');
	return id;
}

async function gestureRoute(
	req: Request,
	project: Project,
	step: string,
	local: boolean,
): Promise<Response | undefined> {
	const body = await readBody(req);
	switch (step) {
		case "begin": {
			const id = project.beginGesture({
				actor: readActor(body, local ? "ai" : "human"),
				label: optString(body, "label") ?? "끌기",
			});
			return ok({ gesture_id: id });
		}
		case "update": {
			const result = project.updateGesture(gestureId(body), readCommands(body));
			return ok({
				accepted: result.ok,
				changed_ids: result.changed_ids as unknown as Json,
				errors: result.errors as unknown as Json,
			});
		}
		case "commit": {
			const entry = project.commitGesture(gestureId(body));
			return ok({
				entry: (entry ?? null) as unknown as Json,
				revision: project.revision,
			});
		}
		case "cancel":
			project.cancelGesture(gestureId(body));
			return ok({ canceled: true, revision: project.revision });
		default:
			return undefined;
	}
}

/**
 * The file bytes of a photo or video into the project. `phoneAccess`: the paired phone (a still-allowed check, and the
 * asset is registered in the same request). `remoteAccess`: the same checks without the registration, for the remote
 * address (the page adds the asset itself); it says the tailnet device still may. Either one means the guarded
 * upload: one `name` query, an image or video extension and container, no raw probe error, no `as=reference`, and an
 * import folder inside the project.
 */
export async function importRoute(
	req: Request,
	ctx: Pick<RouteContext, "jobs">,
	project: Project,
	phoneAccess?: () => void,
	remoteAccess?: () => void,
): Promise<Response> {
	const stillAllowed = phoneAccess ?? remoteAccess;
	const guarded = stillAllowed !== undefined;
	const query = new URL(req.url).searchParams;
	const raw = query.get("name");
	if (!raw) throw badRequest('"name" (query) is required');
	if (guarded) {
		stillAllowed?.();
		phoneUploadName(req);
	}
	const as = query.get("as");
	if (as !== null && as !== REFERENCE_KIND)
		throw badRequest(`"as" (query) can only be ${REFERENCE_KIND}`);
	const name = importName(raw);
	const dir = join(project.dir, IMPORT_DIR);
	if (
		guarded &&
		[join(project.dir, "media"), dir].some(
			(path) =>
				existsSync(path) &&
				realpathSync(path) !==
					join(realpathSync(project.dir), path.slice(project.dir.length + 1)),
		)
	)
		throw apiError(
			403,
			"phone_import_forbidden",
			"The import folder is outside this project.",
		);
	mkdirSync(dir, { recursive: true });
	const tmp = join(dir, `.import.${process.pid}.${crypto.randomUUID()}.tmp`);
	try {
		// Stream to an owned temp file; validation precedes atomic no-overwrite placement.
		const hashed = await receiveUpload(req.body, tmp, stillAllowed);
		const { media, kind } = await readUpload(
			tmp,
			name,
			hashed,
			ctx.jobs.dataDir,
			stillAllowed,
		);
		if (as === REFERENCE_KIND && kind !== "video")
			throw apiError(
				415,
				"unsupported_media",
				`${name} is not a video; a reference is a video file`,
			);
		// Only accepted bytes acquire a final name; failures leave only the owned temp file.
		const { rel } = await placeImported(
			project.dir,
			name,
			tmp,
			hashed,
			ctx.jobs.assetWorkspace,
		);
		if (as === REFERENCE_KIND) {
			return ok({
				path: rel,
				kind: REFERENCE_KIND,
				// Ready for `asset.add`; a reference is never placed on a track.
				asset: referenceAsset(name, rel, media),
				metadata: media.metadata as unknown as Json,
				default_duration_us: null,
			});
		}
		const answer = {
			path: rel,
			kind,
			// Ready for `segment.insert`'s or `segment.add`'s `asset` (or `asset.add`).
			asset: {
				...uploadedAsset(name, kind, rel, media),
				...(kind === "audio"
					? libraryProvenance(ctx.jobs.dataDir, media.sha256)
					: {}),
			},
			metadata: media.metadata as unknown as Json,
			default_duration_us:
				kind === "image"
					? STILL_DEFAULT_US
					: (media.metadata.duration_us ?? null),
		};
		if (!phoneAccess) return ok(answer);
		const register = async () => {
			phoneAccess();
			const id = newId("asset");
			const result = project.apply({
				commands: { type: "asset.add", params: { ...answer.asset, id } },
				actor: "human",
				label: "휴대폰 미디어 가져오기",
			});
			if (!result.ok)
				throw apiError(
					422,
					"batch_rejected",
					"The uploaded media could not be added to this project.",
				);
			return ok({ ...answer, asset_id: id });
		};
		return project.isDraft ? project.draftTurn(true, register) : register();
	} finally {
		rmSync(tmp, { force: true });
	}
}
