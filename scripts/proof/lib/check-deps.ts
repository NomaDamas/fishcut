// Dependency-direction check for the current tree. Rules (each violation names its rule id):
//   packages-no-apps  nothing under packages/ imports from apps/ (relative path, workspace package name, `apps/...`)
//   core-no-ui        packages/core imports no UI library (react and friends)
//   workspace-export  imports of a workspace with an exports map name a public entry point for the target platform
//   fsd-downward      in apps/web the layers app > pages > widgets > features > entities > shared import
//                     only downward; a slice does not import another slice of its own layer
//                     (the `shared` and `app` layers have segments, not slices)
//   apps-no-sibling-app  an app does not import another app; SIBLING_APP_ALLOWED lists the exceptions, each with a reason
//   product-no-scripts   nothing under apps/ or packages/ imports scripts/ (test files are exempt)
//   web-node-free        a core module that apps/web imports by value (and what it imports by value) has no `node:`
//                        import, so the browser bundle never needs Node
//   core-kernel-leaf     packages/core/kernel is a leaf: its files (tests too) import nothing from packages/core outside
//                        the kernel, so taking a kernel symbol never loads the editor (document, commands, providers, ...)
//   core-capability-no-editor  a capability module (packages/core/publishing, packages/core/providers,
//                        packages/core/project/stages.ts; tests exempt) does not import the editor layers commands,
//                        templates, history, planner, capcut (value or type); CAPABILITY_EDITOR_ALLOWED lists the exceptions
//   core-capability-no-editor-transitive  a file CAPABILITY_EDITOR_ALLOWED lists as `from` (it reaches an editor layer on purpose)
//                        is imported by other capability files only from the barrels in CAPABILITY_EDITOR_BARRELS; a barrel
//                        is restricted the same way, so a capability file cannot reach the editor through the allowed file or its barrel
//   core-providers-registry-top  inside packages/core/providers only the files in PROVIDERS_REGISTRY_IMPORTERS import setup.ts
//                        (the registry that imports every provider; tests exempt), so a provider never imports the registry that imports it
//   core-document-no-capcut    packages/core/document (tests exempt) does not import packages/core/capcut (value or type), so
//                        parsing a document never loads the CapCut module; capcut -> document is the allowed direction
//   core-templates-no-commands  packages/core/templates (tests exempt) does not import packages/core/commands (value or type), so
//                        reading frames, script styles and text styles never loads the command engine; commands -> templates is the allowed direction
// CLI: bun check-deps.ts [--root <repo>]   Scans <root>/apps and <root>/packages.
// Prints one `file:line rule: message` per violation; exits 1 on any, 2 on a tool error.
import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { type Package, exports as resolveExports } from "resolve.exports";
import { extractImports, type ImportRef } from "./imports.ts";

export const FSD_LAYERS = [
	"app",
	"pages",
	"widgets",
	"features",
	"entities",
	"shared",
] as const;
/** Layers whose children are segments, not slices. */
const SLICELESS_LAYERS = new Set(["app", "shared"]);
/** Aliases that apps/web files may use for the FSD root (`@/shared/ui` -> <root>/shared/ui). */
export const FSD_ALIASES = ["@/", "~/"];
/** Package names (or `name/...` prefixes) that count as UI libraries. */
export const UI_LIBS = [
	"react",
	"react-dom",
	"react-native",
	"react-icons",
	"react-router",
	"react-router-dom",
	"qrcode.react",
	"preact",
	"vue",
	"svelte",
	"solid-js",
	"lit",
	"@base-ui/react",
	"@radix-ui",
	"@tanstack/react-query",
	"@tanstack/react-table",
	"@types/react",
	"@types/react-dom",
];

/**
 * App -> sibling app imports that are allowed. `from` and `to` are root-relative prefixes (a folder ends with `/`).
 * An entry needs a reason; a new one is a design decision, not a way to silence the rule.
 */
export const SIBLING_APP_ALLOWED: {
	from: string;
	to: string;
	reason: string;
}[] = [
	{
		from: "apps/cli/src/client.ts",
		to: "apps/server/src/build.ts",
		reason:
			"build tool: the CLI compares its own build identity with the running daemon's (one function, no server runtime)",
	},
	{
		from: "apps/web/build.ts",
		to: "apps/server/src/build.ts",
		reason:
			"build tool: the web bundle is stamped with the same build identity the daemon reports",
	},
	{
		from: "apps/desktop/stage.ts",
		to: "apps/server/src/build.ts",
		reason:
			"build tool: fishcut.app's program folder carries the checkout's git sha and is checked against its build stamp",
	},
	{
		from: "apps/server/",
		to: "apps/desktop/electron/",
		reason:
			"apps/desktop/electron is an install folder, not an app (apps/desktop/README.md): it owns the Electron lookup the export worker needs",
	},
];

/** Capability modules: they stay loadable without the editor (the document's commands, templates, history, planner, CapCut). */
const CAPABILITY_FILES = [
	"packages/core/publishing/",
	"packages/core/providers/",
	"packages/core/project/stages.ts",
];
/** The editor layers a capability module does not import (`packages/core/<layer>`). */
const EDITOR_LAYERS = ["commands", "templates", "history", "planner", "capcut"];

/**
 * Capability -> editor imports that are allowed. `from` and `to` are root-relative prefixes (a folder ends with `/`).
 * Each is a known cut still to make or a reason it must stay; a new entry is a design decision, not a way to silence the rule.
 */
export const CAPABILITY_EDITOR_ALLOWED: {
	from: string;
	to: string;
	reason: string;
}[] = [
	{
		from: "packages/core/publishing/document-credits.ts",
		to: "packages/core/templates/",
		reason:
			"creditsOf reads the document's language (languageOfDocument, a script style's language); it is the one publishing file that reads a document, and review.ts does not import it (#1873)",
	},
];

/**
 * Barrels that may import a CAPABILITY_EDITOR_ALLOWED `from` file (`file` is a root-relative path). Any other capability file
 * importing that file, or importing one of these barrels, reaches the editor layer the exception names.
 */
export const CAPABILITY_EDITOR_BARRELS: { file: string; reason: string }[] = [
	{
		file: "packages/core/publishing/index.ts",
		reason:
			"the publishing barrel re-exports document-credits.ts for the apps; no capability file imports the barrel",
	},
];

/** The provider registry: it imports every provider, so a provider that imports it makes a cycle. */
const PROVIDERS_REGISTRY = "packages/core/providers/setup.ts";
/** The only non-test files in packages/core/providers that import the registry. */
export const PROVIDERS_REGISTRY_IMPORTERS: {
	file: string;
	reason: string;
}[] = [
	{
		file: "packages/core/providers/index.ts",
		reason: "the barrel exports the registry",
	},
];

const isTestFile = (file: string) =>
	/\.test\.[cm]?[jt]sx?$/.test(file) || /(^|\/)(tests?|__tests__)\//.test(file);
const startsWithPath = (path: string, prefix: string) =>
	prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix;

const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", ".run", ".git"]);

export interface Violation {
	file: string;
	line: number;
	rule:
		| "packages-no-apps"
		| "workspace-export"
		| "core-no-ui"
		| "fsd-downward"
		| "apps-no-sibling-app"
		| "product-no-scripts"
		| "web-node-free"
		| "core-kernel-leaf"
		| "core-capability-no-editor"
		| "core-capability-no-editor-transitive"
		| "core-providers-registry-top"
		| "core-document-no-capcut"
		| "core-templates-no-commands";
	message: string;
}

export interface CheckResult {
	files: number;
	imports: number;
	violations: Violation[];
}

function walk(dir: string, out: string[]): void {
	if (!existsSync(dir)) return;
	for (const name of readdirSync(dir)) {
		if (SKIP_DIRS.has(name)) continue;
		const full = join(dir, name);
		const st = statSync(full);
		if (st.isDirectory()) walk(full, out);
		else if (SOURCE_EXT.test(name)) out.push(full);
	}
}

/** Resolve public workspace entries for the Bun runtime or the production browser bundle.
 * Manifests without exports keep the folder/subpath convention (including the test fixtures). */
function workspaceResolver(
	root: string,
	violations: Violation[],
): ImportTarget {
	const packages = new Map<string, { dir: string; manifest: Package }>();
	const targets = new Map<string, string>();
	const reported = new Set<string>();
	for (const group of ["apps", "packages"]) {
		const base = join(root, group);
		if (!existsSync(base)) continue;
		for (const name of readdirSync(base)) {
			const dir = `${group}/${name}`;
			const pkg = join(root, dir, "package.json");
			if (!existsSync(pkg)) continue;
			const manifest = JSON.parse(readFileSync(pkg, "utf8")) as Package;
			if (manifest.name) packages.set(manifest.name, { dir, manifest });
		}
	}
	return (file, ref, browser) => {
		const spec = ref.specifier;
		const name = packageRoot(spec);
		const pkg = packages.get(name);
		if (!pkg) return undefined;
		if (pkg.manifest.exports === undefined) {
			if (spec === name && pkg.manifest.main)
				return posix(join(pkg.dir, pkg.manifest.main));
			return pkg.dir + spec.slice(name.length);
		}
		const require = ref.kind === "require";
		const key = `${browser}:${require}:${Boolean(ref.typeOnly)}:${spec}`;
		const cached = targets.get(key);
		if (cached) return cached;
		try {
			const conditions = [browser ? "module" : "bun"];
			if (ref.typeOnly) conditions.push("types");
			const entries = resolveExports(pkg.manifest, spec, {
				browser,
				require,
				conditions,
			});
			const entry = entries?.[0];
			if (!entry) throw new Error("no matching export");
			const target = posix(
				relative(root, Bun.resolveSync(entry, join(root, pkg.dir))),
			);
			targets.set(key, target);
			return target;
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			const message = `cannot resolve ${spec} using ${pkg.dir}/package.json (${browser ? "browser" : "bun"}, ${require ? "require" : "import"}): ${detail}`;
			const id = `${file}:${ref.line}:${message}`;
			if (!reported.has(id)) {
				reported.add(id);
				violations.push({
					file,
					line: ref.line,
					rule: "workspace-export",
					message,
				});
			}
			return undefined;
		}
	};
}

function packageRoot(specifier: string): string {
	const parts = specifier.split("/");
	return specifier.startsWith("@")
		? parts.slice(0, 2).join("/")
		: (parts[0] ?? specifier);
}

function isUiLib(specifier: string): boolean {
	const pkg = packageRoot(specifier);
	return UI_LIBS.some(
		(lib) =>
			pkg === lib || specifier === lib || specifier.startsWith(`${lib}/`),
	);
}

const isCoreTarget = (target: string | undefined): target is string =>
	target === "packages/core" || target?.startsWith("packages/core/") === true;

const posix = (p: string) => p.split(sep).join("/");

/** The file a root-relative import target names, or undefined (a folder resolves to its index). */
function resolveSource(root: string, target: string): string | undefined {
	for (const c of [
		target,
		`${target}.ts`,
		`${target}.tsx`,
		`${target}/index.ts`,
	]) {
		const abs = join(root, c);
		if (existsSync(abs) && statSync(abs).isFile()) return c;
	}
	return undefined;
}

/**
 * The first `node:` (or `bun:`) import reachable from `start` through value imports inside packages/core, as
 * `file` and the chain that led there; undefined when the browser can load it.
 */
function findNodeImport(
	root: string,
	start: string,
	targetOf: ImportTarget,
	seen: Set<string>,
): { file: string; specifier: string } | undefined {
	if (seen.has(start)) return undefined;
	seen.add(start);
	const text = readFileSync(join(root, start), "utf8");
	for (const ref of extractImports(text)) {
		if (ref.typeOnly || ref.macro) continue;
		if (/^(node|bun):/.test(ref.specifier))
			return { file: start, specifier: ref.specifier };
		const next = targetOf(start, ref, true);
		const file = isCoreTarget(next) ? resolveSource(root, next) : undefined;
		if (!file) continue;
		const hit = findNodeImport(root, file, targetOf, seen);
		if (hit) return hit;
	}
	return undefined;
}

type ImportTarget = (
	from: string,
	ref: ImportRef,
	browser: boolean,
) => string | undefined;

function importResolver(
	root: string,
	webSrc: string,
	violations: Violation[],
): ImportTarget {
	const workspaceTarget = workspaceResolver(root, violations);
	return (from, ref, browser) => {
		const spec = ref.specifier;
		if (spec.startsWith(".")) return posix(join(dirname(from), spec));
		if (from.startsWith("apps/web/")) {
			const alias = FSD_ALIASES.find((a) => spec.startsWith(a));
			if (alias) return `${webSrc}/${spec.slice(alias.length)}`;
		}
		if (spec.startsWith("apps/") || spec.startsWith("packages/")) return spec;
		return workspaceTarget(from, ref, browser);
	};
}

export function checkTree(root: string): CheckResult {
	root = realpathSync(root);
	const files: string[] = [];
	walk(join(root, "apps"), files);
	walk(join(root, "packages"), files);
	const webSrc = existsSync(join(root, "apps/web/src"))
		? "apps/web/src"
		: "apps/web";
	const violations: Violation[] = [];
	const targetOf = importResolver(root, webSrc, violations);
	let importCount = 0;
	const nodeFree = new Map<string, ReturnType<typeof findNodeImport>>();

	for (const abs of files) {
		const file = posix(relative(root, abs));
		const imports = extractImports(readFileSync(abs, "utf8"));
		importCount += imports.length;
		const inPackages = file.startsWith("packages/");
		const inCore = file.startsWith("packages/core/");
		const inWeb = file.startsWith("apps/web/");
		const inApps = file.startsWith("apps/");
		const test = isTestFile(file);
		const appName = inApps ? file.split("/")[1] : undefined;
		const fileLayer =
			inWeb && file.startsWith(`${webSrc}/`)
				? file.slice(webSrc.length + 1).split("/")
				: undefined;
		const fileLayerIdx = fileLayer
			? FSD_LAYERS.indexOf(fileLayer[0] as (typeof FSD_LAYERS)[number])
			: -1;

		for (const ref of imports) {
			const spec = ref.specifier;
			const add = (rule: Violation["rule"], message: string) =>
				violations.push({
					file,
					line: ref.line,
					rule,
					message: `${message} (import "${spec}")`,
				});

			const target = targetOf(file, ref, file.startsWith(`${webSrc}/`));

			if (inPackages && target?.startsWith("apps/")) {
				add(
					"packages-no-apps",
					`${file.split("/").slice(0, 2).join("/")} must not depend on apps/ (${target.split("/").slice(0, 2).join("/")})`,
				);
			}
			if (appName && target?.startsWith("apps/") && !test) {
				const targetApp = target.split("/")[1];
				if (
					targetApp !== appName &&
					!SIBLING_APP_ALLOWED.some(
						(a) => startsWithPath(file, a.from) && startsWithPath(target, a.to),
					)
				) {
					add(
						"apps-no-sibling-app",
						`apps/${appName} must not depend on the app apps/${targetApp} (SIBLING_APP_ALLOWED lists the exceptions)`,
					);
				}
			}
			if ((inApps || inPackages) && !test && target?.startsWith("scripts/")) {
				add(
					"product-no-scripts",
					`product code must not depend on scripts/ (${target.split("/").slice(0, 3).join("/")})`,
				);
			}
			if (
				inWeb &&
				file.startsWith(`${webSrc}/`) &&
				!test &&
				!ref.typeOnly &&
				!ref.macro &&
				isCoreTarget(target)
			) {
				const entry = resolveSource(root, target);
				if (entry) {
					if (!nodeFree.has(entry))
						nodeFree.set(
							entry,
							findNodeImport(root, entry, targetOf, new Set()),
						);
					const hit = nodeFree.get(entry);
					if (hit)
						add(
							"web-node-free",
							`apps/web imports ${entry} by value, which reaches ${hit.specifier} in ${hit.file}`,
						);
				}
			}
			if (
				file.startsWith("packages/core/kernel/") &&
				isCoreTarget(target) &&
				target !== "packages/core/kernel" &&
				!target.startsWith("packages/core/kernel/")
			) {
				add(
					"core-kernel-leaf",
					`packages/core/kernel must not import another core module (${target.split("/").slice(0, 3).join("/")})`,
				);
			}
			if (
				!test &&
				CAPABILITY_FILES.some((c) => startsWithPath(file, c)) &&
				target?.startsWith("packages/core/")
			) {
				const layer = target.split("/")[2];
				if (
					layer &&
					EDITOR_LAYERS.includes(layer) &&
					!CAPABILITY_EDITOR_ALLOWED.some(
						(a) => startsWithPath(file, a.from) && startsWithPath(target, a.to),
					)
				) {
					add(
						"core-capability-no-editor",
						`${file.split("/").slice(0, 3).join("/")} must not import the editor layer packages/core/${layer} (CAPABILITY_EDITOR_ALLOWED lists the exceptions)`,
					);
				}
			}
			if (!test && target?.startsWith("packages/core/")) {
				const inCapability = CAPABILITY_FILES.some((c) =>
					startsWithPath(file, c),
				);
				const inProviders = file.startsWith("packages/core/providers/");
				const resolved =
					inCapability || inProviders ? resolveSource(root, target) : undefined;
				if (resolved) {
					const reachesEditor =
						CAPABILITY_EDITOR_ALLOWED.some((a) =>
							startsWithPath(resolved, a.from),
						) || CAPABILITY_EDITOR_BARRELS.some((b) => b.file === resolved);
					const isBarrel = CAPABILITY_EDITOR_BARRELS.some(
						(b) => b.file === file,
					);
					const isAllowedFrom = CAPABILITY_EDITOR_ALLOWED.some((a) =>
						startsWithPath(resolved, a.from),
					);
					if (inCapability && reachesEditor && !(isBarrel && isAllowedFrom)) {
						add(
							"core-capability-no-editor-transitive",
							`${file} reaches the editor layer through ${resolved} (a CAPABILITY_EDITOR_ALLOWED file or a barrel that exports one); only the barrels in CAPABILITY_EDITOR_BARRELS may import a CAPABILITY_EDITOR_ALLOWED file`,
						);
					}
					if (
						inProviders &&
						resolved === PROVIDERS_REGISTRY &&
						!PROVIDERS_REGISTRY_IMPORTERS.some((i) => i.file === file)
					) {
						add(
							"core-providers-registry-top",
							`${file} must not import the provider registry ${PROVIDERS_REGISTRY}, which imports every provider (PROVIDERS_REGISTRY_IMPORTERS lists the exceptions)`,
						);
					}
				}
			}
			if (
				!test &&
				file.startsWith("packages/core/document/") &&
				target !== undefined &&
				(target === "packages/core/capcut" ||
					target.startsWith("packages/core/capcut/"))
			) {
				add(
					"core-document-no-capcut",
					`packages/core/document must not import the CapCut module (${target.split("/").slice(0, 4).join("/")}); the CapCut codec imports document, not the reverse`,
				);
			}
			if (
				!test &&
				file.startsWith("packages/core/templates/") &&
				target !== undefined &&
				(target === "packages/core/commands" ||
					target.startsWith("packages/core/commands/"))
			) {
				add(
					"core-templates-no-commands",
					`packages/core/templates must not import the command engine (${target.split("/").slice(0, 4).join("/")}); commands import templates, not the reverse`,
				);
			}
			if (inCore && !spec.startsWith(".") && isUiLib(spec)) {
				add(
					"core-no-ui",
					`packages/core must not import the UI library ${packageRoot(spec)}`,
				);
			}
			if (fileLayer && fileLayerIdx >= 0 && target?.startsWith(`${webSrc}/`)) {
				const targetParts = target.slice(webSrc.length + 1).split("/");
				const targetLayerIdx = FSD_LAYERS.indexOf(
					targetParts[0] as (typeof FSD_LAYERS)[number],
				);
				if (targetLayerIdx >= 0) {
					const fileName = FSD_LAYERS[fileLayerIdx];
					const targetName = FSD_LAYERS[targetLayerIdx];
					if (targetLayerIdx < fileLayerIdx) {
						add(
							"fsd-downward",
							`${fileName} must not import from the higher layer ${targetName}`,
						);
					} else if (
						targetLayerIdx === fileLayerIdx &&
						!SLICELESS_LAYERS.has(targetName as string) &&
						targetParts[1] !== fileLayer[1]
					) {
						add(
							"fsd-downward",
							`${fileName}/${fileLayer[1]} must not import the sibling slice ${targetName}/${targetParts[1]}`,
						);
					}
				}
			}
		}
	}
	violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
	return { files: files.length, imports: importCount, violations };
}

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: { root: { type: "string" } },
		});
		const root = resolve(values.root ?? join(import.meta.dir, "../../.."));
		const result = checkTree(root);
		for (const v of result.violations)
			console.log(`${v.file}:${v.line} ${v.rule}: ${v.message}`);
		if (result.violations.length > 0) {
			console.log(
				`deps FAIL: ${result.violations.length} violation(s) in ${result.files} files`,
			);
			process.exit(1);
		}
		console.log(
			`deps ok: ${result.files} files, ${result.imports} imports (packages-no-apps, workspace-export, core-no-ui, fsd-downward, apps-no-sibling-app, product-no-scripts, web-node-free, core-kernel-leaf, core-capability-no-editor, core-capability-no-editor-transitive, core-providers-registry-top, core-document-no-capcut, core-templates-no-commands)`,
		);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(2);
	}
}
