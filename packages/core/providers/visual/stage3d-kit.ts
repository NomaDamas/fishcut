// The Blender 3D kit (stage3d/kit next to this file, glossary 키트 모듈) as data for the editor and the 3D clip cache (#837).
// A kit module is a folder `<kind folder>/<id>/` with module.json (data) and module.py (Blender code); the kit has no
// central list, so the folders are the catalog. This file reads module.json as it is (the kit's registry.py owns its
// shape and checks it with `./fishcut 3d check`), hashes what decides a cut's pixels, and asks the kit itself whether a
// cuts file renders (`cli.py render --dry-run`, the one check of module combinations).
// The shape of module.json and the pure helpers over it are in stage3d-kit-schema.ts (no `node:`, so the editor's page reads
// them too, #1873); this file is the node side that reads the folders.

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { sha256FileSync } from "../../file-hash.ts";
import {
	canonicalJson,
	type Json,
	STAGE3D_MODULE_KINDS,
	type Stage3dModuleKind,
} from "../../kernel/index.ts";
import type { ModelEntry } from "../catalog.ts";
import {
	normalizeStage3dCut,
	type Stage3dKit,
	type Stage3dKitModule,
	stage3dModuleOf,
} from "./stage3d-kit-schema.ts";

type Obj = { readonly [key: string]: Json };

/** The 3D tools folder: the kit, its Blender helpers and the Unity renderer. */
export const STAGE3D_TOOLS_DIR = resolve(import.meta.dir, "stage3d");

const FOLDER: { readonly [kind in Stage3dModuleKind]: string } = {
	stage: "stages",
	camera: "cameras",
	motion: "motions",
	look: "looks",
	prop: "props",
};

/**
 * Files outside the module folders that decide every kit cut's pixels (relative to the 3D tools folder): the kit code,
 * its defaults, the Blender helpers and the selected renderer. Renderer-specific files affect only that renderer.
 */
export const STAGE3D_KIT_CODE = [
	"kit/cli.py",
	"kit/compose.py",
	"kit/eevee.py",
	"kit/labels.py",
	"kit/registry.py",
	"kit/runtime.py",
	"kit/defaults.json",
	"blocks.py",
	"export_unity.py",
	"render.sh",
	"clips.py",
	"unity/ShotsUnity.cs",
] as const;

/** Models whose 3D stage file is a kit cuts file (`params.stage3d_file: "kit-cuts"`): their cuts pick kit modules. */
export function isKitModel(model: ModelEntry | undefined): boolean {
	return model?.params?.stage3d_file === "kit-cuts";
}

/** Every module of the kit (module.json as written) and the kit defaults. */
export function loadStage3dKit(dir: string = STAGE3D_TOOLS_DIR): Stage3dKit {
	const kitDir = join(dir, "kit");
	const defaults = JSON.parse(
		readFileSync(join(kitDir, "defaults.json"), "utf8"),
	) as { look: string; camera: string };
	const modules: Stage3dKitModule[] = [];
	for (const kind of STAGE3D_MODULE_KINDS) {
		const folder = join(kitDir, FOLDER[kind]);
		if (!existsSync(folder)) continue;
		for (const id of readdirSync(folder).sort()) {
			const file = join(folder, id, "module.json");
			if (!existsSync(file)) continue;
			const m = JSON.parse(readFileSync(file, "utf8")) as Stage3dKitModule;
			if (m.id !== id || m.kind !== kind) continue; // `./fishcut 3d check` names the problem
			modules.push(m);
		}
	}
	return {
		defaults: { look: defaults.look, camera: defaults.camera },
		modules,
	};
}

function fileHash(path: string): string {
	return sha256FileSync(path);
}

/** Relative path -> sha256 of every file under `folder` (sorted, so the same folder always hashes the same). */
function folderHashes(folder: string): { [rel: string]: string } {
	const out: { [rel: string]: string } = {};
	const walk = (d: string) => {
		for (const name of readdirSync(d).sort()) {
			if (name === "__pycache__" || name.startsWith(".")) continue;
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else out[relative(folder, p)] = fileHash(p);
		}
	};
	if (existsSync(folder)) walk(folder);
	return out;
}

/**
 * The cache key of one rendered 3D cut (#837): sha256 over what decides its pixels. That is the model, the 3D stage
 * outside its cut list (size, fps, file-wide defaults), the cut and, for a kit model, the cut normalized
 * (normalizeStage3dCut: a default named or left out is the same cut), the files of each module the cut uses and the kit
 * code (STAGE3D_KIT_CODE). The same key means the clip already rendered can be used again.
 */
export function stage3dCutKey(o: {
	readonly model: ModelEntry;
	readonly frame: Obj;
	readonly cut: Obj;
	readonly kit?: Stage3dKit;
	readonly dir?: string;
}): string {
	const dir = o.dir ?? STAGE3D_TOOLS_DIR;
	const modules: { [kind: string]: Json } = {};
	const code: { [rel: string]: string } = {};
	let cut = o.cut;
	if (isKitModel(o.model)) {
		const kit = o.kit ?? loadStage3dKit(dir);
		cut = normalizeStage3dCut(o.cut, kit);
		for (const kind of STAGE3D_MODULE_KINDS) {
			const id = stage3dModuleOf(o.cut, kind, kit);
			if (!id) continue;
			modules[kind] = {
				id,
				files: kit.modules.some((m) => m.kind === kind && m.id === id)
					? folderHashes(join(dir, "kit", FOLDER[kind], id))
					: {},
			};
		}
		for (const rel of STAGE3D_KIT_CODE) {
			if (
				o.model.served_by === "blender-eevee" &&
				(rel === "export_unity.py" ||
					rel === "unity/ShotsUnity.cs" ||
					rel === "render.sh")
			)
				continue;
			if (o.model.served_by === "blender-unity" && rel === "kit/eevee.py")
				continue;
			const p = join(dir, rel);
			if (existsSync(p)) code[rel] = fileHash(p);
		}
	}
	return createHash("sha256")
		.update(
			canonicalJson({
				model: o.model.id,
				provider: o.model.served_by,
				params: o.model.params,
				weights: o.model.weights ?? [],
				frame: o.frame,
				cut,
				modules,
				code,
			}),
		)
		.digest("hex");
}

/**
 * Asks the kit whether a kit cuts file renders, without rendering (`cli.py render --dry-run`: module ids, values and
 * combinations, stage3d/README.md). The kit's message, or undefined when it renders; undefined too when no
 * python3 is on PATH (the render then reports the same problem).
 */
export function kitCutsProblem(
	stage3d: Obj,
	dir: string = STAGE3D_TOOLS_DIR,
): string | undefined {
	const python = Bun.which("python3");
	if (!python) return undefined;
	const work = mkdtempSync(join(tmpdir(), "fishcut-kit-check-"));
	try {
		const file = join(work, "cuts.json");
		writeFileSync(file, JSON.stringify(stage3d));
		const r = Bun.spawnSync(
			[
				python,
				join(dir, "kit", "cli.py"),
				"render",
				file,
				"--out",
				join(work, "out"),
				"--dry-run",
			],
			{ stdout: "ignore", stderr: "pipe" },
		);
		if (r.exitCode === 0) return undefined;
		const text = new TextDecoder().decode(r.stderr).trim();
		return (
			text.replaceAll(`${file}: `, "").split("\n").at(-1) ||
			`the 3D kit refused the cut (exit ${r.exitCode})`
		);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
