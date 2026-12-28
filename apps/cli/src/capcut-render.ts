// The draft stays read-only. Import a private project, ask the daemon for its normal export, and publish the movie
// at the requested path. Proof may keep the imported project and its export together for diagnostics and controls.
import {
	constants,
	copyFileSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, sep } from "node:path";
import { canonicalPath } from "@fishcut/core/capcut/draft-sync";
import { readExportSettings } from "@fishcut/core/protocol/export-settings";
import { importDraft } from "./capcut-draft.ts";
import {
	DaemonClient,
	defaultEndpoint,
	type EndedJob,
	failure,
	jobFailure,
	jobSaid,
	jobStatus,
} from "./client.ts";

export const CAPCUT_RENDER_FLAGS = {
	"project-out": { type: "string" },
	codec: { type: "string" },
	resolution: { type: "string" },
	bitrate: { type: "string" },
	"bitrate-kbps": { type: "string" },
	crf: { type: "string" },
	"no-start": { type: "boolean" },
} as const;

interface RenderOptions {
	readonly out: string;
	readonly projectOut?: string | undefined;
	readonly settings: Record<string, unknown>;
	readonly dataDir?: string | undefined;
	readonly socket?: string | undefined;
	readonly start: boolean;
	readonly notice?: ((line: string) => void) | undefined;
}

function requireNew(path: string): void {
	if (lstatSync(path, { throwIfNoEntry: false }))
		throw failure("conflict", `output already exists: ${path}`);
}

function requireFolder(path: string): void {
	if (!statSync(path, { throwIfNoEntry: false })?.isDirectory())
		throw failure("usage", `output parent must be an existing folder: ${path}`);
}

function inside(path: string, folder: string): boolean {
	const a = path.toLowerCase();
	const b = folder.toLowerCase();
	return a === b || a.startsWith(b + sep);
}

function requireOutsideDraft(path: string, draft: string): void {
	if (
		inside(path, draft) ||
		path.toLowerCase().split(sep).includes("com.lveditor.draft")
	)
		throw failure(
			"usage",
			`render outputs may not be written into a CapCut draft: ${path}`,
		);
}

export async function renderCapcutDraft(source: string, o: RenderOptions) {
	const sourceStat = statSync(source, { throwIfNoEntry: false });
	if (!sourceStat) throw failure("not_found", `no such draft: ${source}`);
	const input = realpathSync(source);
	const draft = sourceStat.isDirectory() ? input : dirname(input);
	if (!sourceStat.isDirectory() && !input.endsWith(`${sep}draft_info.json`))
		throw failure(
			"usage",
			"render takes a CapCut draft folder or its draft_info.json",
		);

	const requested = canonicalPath(o.out);
	const retained =
		o.projectOut === undefined ? undefined : canonicalPath(o.projectOut);
	requireOutsideDraft(requested, draft);
	const container = extname(requested).slice(1);
	try {
		readExportSettings({ ...o.settings, container });
	} catch (e) {
		throw failure("usage", (e as Error).message);
	}

	const rel = `exports/render.${container}`;
	const internalOut =
		retained !== undefined &&
		(requested === join(retained, rel) ||
			o.out === join(o.projectOut ?? "", rel));
	const out = internalOut ? join(retained, rel) : requested;
	if (retained !== undefined) {
		requireOutsideDraft(retained, draft);
		requireFolder(dirname(retained));
		requireNew(retained);
		if (!internalOut && inside(out, retained))
			throw failure("usage", `an output inside --project-out must be ${rel}`);
	}
	if (!internalOut) {
		requireFolder(dirname(out));
		requireNew(out);
	}

	const client = new DaemonClient(
		defaultEndpoint({
			...(o.dataDir ? { dataDir: o.dataDir } : {}),
			...(o.socket ? { socket: o.socket } : {}),
		}),
	);
	const scratch = canonicalPath(tmpdir());
	if (retained === undefined) requireOutsideDraft(scratch, draft);
	const project = retained ?? mkdtempSync(join(scratch, "fc-capcut-render-"));
	if (retained !== undefined) mkdirSync(retained);
	let base: string | undefined;
	let activeJob: string | undefined;
	try {
		const imported = importDraft(draft, project, true);
		await client.ensure({
			start: o.start,
			...(o.notice ? { notice: o.notice } : {}),
		});
		const opened = await client.requestOk("POST", "/api/projects/open", {
			path: project,
		});
		const id = (opened.project as { id: string }).id;
		base = `/api/projects/${encodeURIComponent(id)}`;
		const queued = await client.requestOk("POST", `${base}/jobs`, {
			type: "export.render",
			params: { ...o.settings, container, out: rel },
		});
		activeJob = (queued.job as { id: string }).id;
		const answer = await jobStatus(client, activeJob, true);
		activeJob = undefined;
		const job = answer.job as EndedJob & {
			result?: {
				path: string;
				width: number;
				height: number;
				frames: number;
				duration_us: number;
				/** Colour lookups the export could not find or read: drawn without them. */
				missing_luts?: string[];
			};
		};
		if (job.status !== "done" || !job.result)
			throw jobFailure("render_failed", job, jobSaid(job));
		if (job.result.path !== rel)
			throw failure(
				"render_failed",
				`export returned an unexpected path: ${job.result.path}`,
			);

		const rendered = join(project, rel);
		if (!statSync(rendered, { throwIfNoEntry: false })?.size)
			throw failure("render_failed", "export produced no movie");
		if (!internalOut) {
			try {
				copyFileSync(
					rendered,
					out,
					constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
				);
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code === "EEXIST")
					throw failure("conflict", `output already exists: ${out}`);
				throw e;
			}
		}
		const notSupported =
			imported.resources?.records.filter((r) => r.class === "not-supported") ??
			[];
		const missingLuts = job.result.missing_luts ?? [];
		return {
			ok: true,
			path: out,
			width: job.result.width,
			height: job.result.height,
			frames: job.result.frames,
			duration_us: job.result.duration_us,
			...(retained !== undefined ? { project: retained } : {}),
			has_limitations:
				notSupported.length > 0 ||
				missingLuts.length > 0 ||
				imported.notDrawn.length > 0 ||
				imported.layerConflicts > 0 ||
				(imported.resources?.unclassified ?? 0) > 0 ||
				(imported.resources?.dangling ?? 0) > 0,
			not_supported: notSupported,
			not_drawn: imported.notDrawn,
			layer_conflicts: imported.layerConflicts,
			unclassified: imported.resources?.unclassified ?? 0,
			dangling: imported.resources?.dangling ?? 0,
			missing_luts: missingLuts,
		};
	} finally {
		// If polling lost its connection, ask for cancellation before removing files that the job may still need.
		let closed = base === undefined;
		try {
			if (activeJob !== undefined) {
				await client.request(
					"POST",
					`/api/jobs/${encodeURIComponent(activeJob)}/cancel`,
				);
				await jobStatus(client, activeJob, true);
			}
			if (base !== undefined) {
				await client.requestOk("POST", `${base}/close`);
				closed = true;
			}
		} catch (e) {
			o.notice?.(
				`could not close render project ${project}: ${(e as Error).message}`,
			);
		}
		if (retained === undefined && closed)
			rmSync(project, { recursive: true, force: true });
	}
}
