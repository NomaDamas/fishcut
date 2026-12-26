import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	CAPABILITY_EDITOR_ALLOWED,
	CAPABILITY_EDITOR_BARRELS,
	checkTree,
	PROVIDERS_REGISTRY_IMPORTERS,
	SIBLING_APP_ALLOWED,
} from "../lib/check-deps.ts";
import { cleanTemps, PROOF_DIR, REPO_ROOT, sh, tempDir } from "./helpers.ts";

afterAll(cleanTemps);

const fixture = (name: string) => join(PROOF_DIR, "tests/fixtures/deps", name);
const brief = (root: string) =>
	checkTree(root).violations.map((v) => `${v.file}:${v.line} ${v.rule}`);

describe("dependency direction", () => {
	test("legal imports pass, and import-looking text in comments and strings is not an import", () => {
		const result = checkTree(fixture("clean"));
		expect(result.violations).toEqual([]);
		expect(result.files).toBe(11);
	});

	test("packages/core importing apps/ is rejected by path, package name and apps/ specifier", () => {
		expect(brief(fixture("core-imports-app"))).toEqual([
			"packages/core/commands/bad-relative.ts:1 packages-no-apps",
			"packages/core/history/bad-name.ts:1 packages-no-apps",
			"packages/core/storage/bad-path.ts:1 packages-no-apps",
		]);
	});

	test("packages/core importing react is rejected (static, type-only and dynamic)", () => {
		expect(brief(fixture("core-imports-react"))).toEqual([
			"packages/core/effects/ui.ts:1 core-no-ui",
			"packages/core/effects/ui.ts:2 core-no-ui",
			"packages/core/effects/ui.ts:4 core-no-ui",
		]);
	});

	test("apps/web layers import only downward, by relative path and by alias", () => {
		expect(brief(fixture("fsd-upward"))).toEqual([
			"apps/web/src/entities/clip/model.ts:2 fsd-downward",
			"apps/web/src/features/split-clip/index.ts:1 fsd-downward",
			"apps/web/src/shared/lib/uses-widget.ts:1 fsd-downward",
		]);
	});

	test("a slice does not import a sibling slice of its own layer", () => {
		expect(brief(fixture("fsd-same-layer"))).toEqual([
			"apps/web/src/entities/clip/index.ts:1 fsd-downward",
			"apps/web/src/features/a/index.ts:1 fsd-downward",
		]);
	});

	test("the CLI exits 1 and names the rule on a violation, 0 on a clean tree", async () => {
		const bad = await sh([
			"bun",
			join(PROOF_DIR, "lib/check-deps.ts"),
			"--root",
			fixture("core-imports-app"),
		]);
		expect(bad.code).toBe(1);
		expect(bad.stdout).toContain("packages-no-apps");
		expect(bad.stdout).toContain("deps FAIL: 3 violation(s)");
		const good = await sh([
			"bun",
			join(PROOF_DIR, "lib/check-deps.ts"),
			"--root",
			fixture("clean"),
		]);
		expect(good.code).toBe(0);
		expect(good.stdout).toContain("deps ok");
	});

	test("a bad import planted in a copy of the real tree is rejected; the real tree is clean", async () => {
		expect(brief(REPO_ROOT)).toEqual([]);

		const copy = tempDir("fishcutpt-tree.");
		for (const dir of ["apps", "packages"]) {
			if (!existsSync(join(REPO_ROOT, dir))) continue;
			cpSync(join(REPO_ROOT, dir), join(copy, dir), {
				recursive: true,
				filter: (src) => !src.includes("node_modules"),
			});
		}
		mkdirSync(join(copy, "apps/server"), { recursive: true });
		writeFileSync(
			join(copy, "apps/server/main.ts"),
			"export const main = 1;\n",
		);
		const entry = join(copy, "packages/core/index.ts");
		writeFileSync(
			entry,
			`${readFileSync(entry, "utf8")}import { main } from "../../apps/server/main.ts";\nexport const planted = main;\n`,
		);
		expect(brief(copy)).toEqual(["packages/core/index.ts:3 packages-no-apps"]);
		const cli = await sh([
			"bun",
			join(PROOF_DIR, "lib/check-deps.ts"),
			"--root",
			copy,
		]);
		expect(cli.code).toBe(1);
	});

	// Each of these plants one violation in a small temp tree and checks that only its rule fires.
	const plant = (files: Record<string, string>) => {
		const root = tempDir("fishcutpt-deps.");
		for (const [rel, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, rel)), { recursive: true });
			writeFileSync(join(root, rel), text);
		}
		return root;
	};

	test("core-no-ui keeps Base UI and React QR components in the web app", () => {
		const components = [
			'export { Button } from "@base-ui/react/button";',
			'export { QRCodeSVG } from "qrcode.react";',
		].join("\n");
		const root = plant({
			"apps/web/src/shared/ui/components.ts": components,
			"packages/core/effects/components.ts": components,
			"packages/core/effects/qr.ts": 'import "qrcode";',
		});
		expect(brief(root)).toEqual([
			"packages/core/effects/components.ts:1 core-no-ui",
			"packages/core/effects/components.ts:2 core-no-ui",
		]);
	});

	test("apps-no-sibling-app: an app importing another app fails, the listed build tool and a test do not", () => {
		const bad = plant({
			"apps/cli/src/other.ts":
				'import { x } from "../../server/src/x.ts";\nexport const y = x;\n',
			"apps/server/src/x.ts": "export const x = 1;\n",
		});
		expect(brief(bad)).toEqual(["apps/cli/src/other.ts:1 apps-no-sibling-app"]);
		const ok = plant({
			"apps/cli/src/client.ts":
				'import { x } from "../../server/src/build.ts";\nexport const y = x;\n',
			"apps/server/src/build.ts": "export const x = 1;\n",
			"apps/cli/test/e2e.test.ts":
				'import { x } from "../../server/src/build.ts";\nexport const y = x;\n',
		});
		expect(brief(ok)).toEqual([]);
		for (const a of SIBLING_APP_ALLOWED)
			expect(a.reason.length).toBeGreaterThan(10);
	});

	test("product-no-scripts: apps and packages importing scripts/ fail, a test file does not", () => {
		const bad = plant({
			"apps/desktop/launch.ts":
				'import { t } from "../../scripts/proof/e2e/tools.ts";\nexport const y = t;\n',
			"packages/core/a.ts":
				'import { t } from "../../scripts/x.ts";\nexport const y = t;\n',
			"scripts/proof/e2e/tools.ts": "export const t = 1;\n",
			"scripts/x.ts": "export const t = 1;\n",
			"apps/desktop/test/a.test.ts":
				'import { t } from "../../../scripts/x.ts";\nexport const y = t;\n',
		});
		expect(brief(bad)).toEqual([
			"apps/desktop/launch.ts:1 product-no-scripts",
			"packages/core/a.ts:1 product-no-scripts",
		]);
	});

	test("web-node-free: a core module reached by value that imports node: fails, a type import, a macro and a clean module do not", () => {
		const web = (importLine: string) =>
			plant({
				"apps/web/package.json": '{"name": "@fishcut/web"}',
				"packages/core/package.json": '{"name": "@fishcut/core"}',
				"apps/web/src/shared/a.ts": `${importLine}\nexport const y = 1;\n`,
				"packages/core/pure/index.ts":
					'import { n } from "./deep.ts";\nexport const p = n;\n',
				"packages/core/pure/deep.ts": "export const n = 1;\n",
				"packages/core/fs/index.ts":
					'import { m } from "./mid.ts";\nexport const f = m;\n',
				"packages/core/fs/mid.ts":
					'import { readFileSync } from "node:fs";\nexport const m = readFileSync;\n',
				"packages/core/macro/index.ts":
					'import { data } from "./data.ts" with { type: "macro" };\nexport const d = data;\n',
				"packages/core/macro/data.ts":
					'import { readFileSync } from "node:fs";\nexport const data = () => readFileSync;\n',
			});
		expect(brief(web('import { f } from "@fishcut/core/fs";'))).toEqual([
			"apps/web/src/shared/a.ts:1 web-node-free",
		]);
		expect(brief(web('import type { f } from "@fishcut/core/fs";'))).toEqual(
			[],
		);
		expect(brief(web('import { p } from "@fishcut/core/pure";'))).toEqual([]);
		expect(brief(web('import { d } from "@fishcut/core/macro";'))).toEqual([]);
	});

	test("workspace export aliases follow their real targets for direct and transitive web imports", () => {
		const manifest = JSON.parse(
			readFileSync(join(REPO_ROOT, "packages/core/package.json"), "utf8"),
		) as { name: string; exports: Record<string, string> };
		const aliases = [
			"./agent",
			"./providers/reference-ids",
			"./providers/voice-record",
			"./capcut/draft-folder",
			"./capcut/draft-sync",
			"./capcut/draft-batch",
		];
		const files: Record<string, string> = {
			"packages/core/package.json": JSON.stringify(manifest),
		};
		for (const [index, alias] of aliases.entries()) {
			const specifier = manifest.name + alias.slice(1);
			const realTarget = manifest.exports[alias];
			if (!realTarget) throw new Error(`Missing fixture export ${alias}`);
			files[join("packages/core", realTarget)] =
				'import { readFileSync } from "node:fs"; export const value = readFileSync;';
			files[`apps/web/src/app/direct-${index}.ts`] =
				`export { value } from "${specifier}";`;
			files[`apps/web/src/app/types-${index}.ts`] =
				`import type { value } from "${specifier}";`;
			files[`apps/web/src/app/inline-types-${index}.ts`] =
				`export { type value } from "${specifier}";`;
		}
		files["packages/core/kernel/index.ts"] =
			'export { value } from "@fishcut/core/agent";';
		files["apps/web/src/app/transitive.ts"] =
			'export { value } from "@fishcut/core/kernel";';
		expect(brief(plant(files))).toEqual([
			...aliases.map(
				(_, index) => `apps/web/src/app/direct-${index}.ts:1 web-node-free`,
			),
			"apps/web/src/app/transitive.ts:1 web-node-free",
			"packages/core/kernel/index.ts:1 core-kernel-leaf",
		]);
	});

	test("direct and transitive web checks follow the browser bundle's import and require targets", async () => {
		const files = {
			"packages/core/package.json": JSON.stringify({
				name: "@fishcut/core",
				exports: {
					"./feature/*": {
						browser: {
							import: "./web-import/*.ts",
							require: "./web-require/*.ts",
						},
						default: "./native/*.ts",
					},
					"./bridge": "./bridge.ts",
					"./safe-bridge": "./safe-bridge.ts",
					"./require-bridge": "./require-bridge.ts",
				},
			}),
			"packages/core/web-import/safe.ts": "export const value = 1;",
			"packages/core/web-import/unsafe.ts":
				'export { readFileSync as value } from "node:fs";',
			"packages/core/web-require/safe.ts":
				'export { readFileSync as value } from "node:fs";',
			"packages/core/web-require/unsafe.ts": "export const value = 2;",
			"packages/core/native/safe.ts":
				'export { readFileSync as value } from "node:fs";',
			"packages/core/native/unsafe.ts": "export const value = 3;",
			"packages/core/bridge.ts":
				'export { value } from "@fishcut/core/feature/unsafe";',
			"packages/core/safe-bridge.ts":
				'export { value } from "@fishcut/core/feature/safe";',
			"packages/core/require-bridge.ts":
				'export const value = require("@fishcut/core/feature/safe");',
			"apps/web/src/app/entry.ts": [
				'export { value as safe } from "@fishcut/core/feature/safe";',
				'export { value as unsafe } from "@fishcut/core/feature/unsafe";',
				'export { value as viaBridge } from "@fishcut/core/bridge";',
				'export const unsafeRequire = require("@fishcut/core/feature/safe");',
				'export const safeRequire = require("@fishcut/core/feature/unsafe");',
				'export { value as safeViaBridge } from "@fishcut/core/safe-bridge";',
				'export { value as nestedRequire } from "@fishcut/core/require-bridge";',
			].join("\n"),
		};
		const root = plant(files);
		const modules = join(root, "apps/web/node_modules/@fishcut");
		mkdirSync(modules, { recursive: true });
		symlinkSync(join(root, "packages/core"), join(modules, "core"), "dir");
		const bundle = await Bun.build({
			entrypoints: [join(root, "apps/web/src/app/entry.ts")],
			target: "browser",
			metafile: true,
			define: { "process.env.NODE_ENV": '"production"' },
		});
		expect(bundle.success).toBe(true);
		const inputs = Object.keys(bundle.metafile?.inputs ?? {});
		for (const entry of [
			"web-import/safe",
			"web-import/unsafe",
			"web-require/safe",
			"web-require/unsafe",
		])
			expect(
				inputs.some((path) => path.endsWith(`/${entry}.ts`)),
				entry,
			).toBe(true);
		expect(inputs.some((path) => path.includes("/native/"))).toBe(false);
		expect(brief(root)).toEqual([
			"apps/web/src/app/entry.ts:2 web-node-free",
			"apps/web/src/app/entry.ts:3 web-node-free",
			"apps/web/src/app/entry.ts:4 web-node-free",
			"apps/web/src/app/entry.ts:7 web-node-free",
		]);
	});

	test("a missing workspace export reports the importing file and subpath", async () => {
		const root = plant({
			"packages/core/package.json":
				'{"name":"@fishcut/core","exports":{".":"./index.ts"}}',
			"packages/core/index.ts": "export const value=1;",
			"apps/web/src/app/entry.ts":
				'export { value } from "@fishcut/core/no-such-export";',
		});
		expect(brief(root)).toEqual([
			"apps/web/src/app/entry.ts:1 workspace-export",
		]);
		const result = await sh([
			"bun",
			join(PROOF_DIR, "lib/check-deps.ts"),
			"--root",
			root,
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toContain(
			"apps/web/src/app/entry.ts:1 workspace-export",
		);
		expect(result.stdout).toContain("@fishcut/core/no-such-export");
	});

	test("core-kernel-leaf: a kernel file importing another core module fails (relative, package name, type-only, test file); kernel siblings, node: and a module importing the kernel do not", () => {
		const tree = (kernel: Record<string, string>) =>
			plant({
				"packages/core/package.json": '{"name": "@fishcut/core"}',
				"packages/core/document/index.ts": "export const d = 1;\n",
				"packages/core/program-root.ts": "export const r = 1;\n",
				"packages/core/commands/uses-kernel.ts":
					'import { k } from "../kernel/index.ts";\nexport const c = k;\n',
				"packages/core/kernel/index.ts":
					'import { readFileSync } from "node:fs";\nimport { a } from "./a.ts";\nexport const k = a + readFileSync.length;\n',
				"packages/core/kernel/a.ts": "export const a = 1;\n",
				...kernel,
			});
		expect(brief(tree({}))).toEqual([]);
		expect(
			brief(
				tree({
					"packages/core/kernel/rel.ts":
						'import { d } from "../document/index.ts";\nexport const x = d;\n',
					"packages/core/kernel/name.ts":
						'import { d } from "@fishcut/core/document";\nexport const x = d;\n',
					"packages/core/kernel/type.ts":
						'import type { d } from "../document/index.ts";\nexport type X = typeof d;\n',
					"packages/core/kernel/root.ts":
						'import { r } from "../program-root.ts";\nexport const x = r;\n',
					"packages/core/kernel/kernel.test.ts":
						'import { d } from "../document/index.ts";\nexport const x = d;\n',
				}),
			),
		).toEqual([
			"packages/core/kernel/kernel.test.ts:1 core-kernel-leaf",
			"packages/core/kernel/name.ts:1 core-kernel-leaf",
			"packages/core/kernel/rel.ts:1 core-kernel-leaf",
			"packages/core/kernel/root.ts:1 core-kernel-leaf",
			"packages/core/kernel/type.ts:1 core-kernel-leaf",
		]);
	});

	test("core-capability-no-editor: publishing, providers and project/stages.ts importing commands, templates, history, planner or capcut fail (relative, package name, type-only, barrel); the document, the kernel, a sibling, a test and the listed exception do not", () => {
		const base = {
			"packages/core/package.json": '{"name": "@fishcut/core"}',
			"packages/core/commands/index.ts": "export const c = 1;\n",
			"packages/core/templates/index.ts": "export const t = 1;\n",
			"packages/core/history/index.ts": "export const h = 1;\n",
			"packages/core/planner/index.ts": "export const p = 1;\n",
			"packages/core/capcut/index.ts": "export const k = 1;\n",
			"packages/core/document/index.ts": "export const d = 1;\n",
			"packages/core/kernel/index.ts": "export const kn = 1;\n",
			"packages/core/project/index.ts": "export const pr = 1;\n",
		};
		expect(brief(plant(base))).toEqual([]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/publishing/rel.ts":
						'import { c } from "../commands/index.ts";\nexport const x = c;\n',
					"packages/core/publishing/type.ts":
						'import type { t } from "../templates/index.ts";\nexport type X = typeof t;\n',
					"packages/core/providers/visual/name.ts":
						'import { h } from "@fishcut/core/history";\nexport const x = h;\n',
					"packages/core/providers/barrel.ts":
						'export { p } from "../planner/index.ts";\n',
					"packages/core/project/stages.ts":
						'import { k } from "../capcut/index.ts";\nexport const x = k;\n',
				}),
			),
		).toEqual([
			"packages/core/project/stages.ts:1 core-capability-no-editor",
			"packages/core/providers/barrel.ts:1 core-capability-no-editor",
			"packages/core/providers/visual/name.ts:1 core-capability-no-editor",
			"packages/core/publishing/rel.ts:1 core-capability-no-editor",
			"packages/core/publishing/type.ts:1 core-capability-no-editor",
		]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/publishing/doc.ts":
						'import { d } from "../document/index.ts";\nimport { kn } from "../kernel/index.ts";\nexport const x = d + kn;\n',
					"packages/core/providers/sibling.ts":
						'import { y } from "./visual/y.ts";\nexport const x = y;\n',
					"packages/core/providers/visual/y.ts": "export const y = 1;\n",
					"packages/core/publishing/x.test.ts":
						'import { c } from "../commands/index.ts";\nexport const x = c;\n',
					"packages/core/project/other.ts":
						'import { c } from "../commands/index.ts";\nexport const x = c;\n',
					"packages/core/commands/uses-providers.ts":
						'import { y } from "../providers/visual/y.ts";\nexport const x = y;\n',
					"packages/core/publishing/document-credits.ts":
						'import { t } from "../templates/index.ts";\nexport const x = t;\n',
				}),
			),
		).toEqual([]);
		for (const a of CAPABILITY_EDITOR_ALLOWED)
			expect(a.reason.length).toBeGreaterThan(10);
	});

	test("core-capability-no-editor-transitive: a capability file importing the allowed document-credits.ts or the publishing barrel fails; the barrel importing document-credits.ts, a test and a non-capability file do not", () => {
		const base = {
			"packages/core/package.json": '{"name": "@fishcut/core"}',
			"packages/core/templates/index.ts": "export const t = 1;\n",
			"packages/core/publishing/document-credits.ts":
				'import { t } from "../templates/index.ts";\nexport const creditsOf = t;\n',
			"packages/core/publishing/index.ts":
				'export * from "./document-credits.ts";\nexport * from "./review.ts";\n',
			"packages/core/publishing/review.ts": "export const review = 1;\n",
		};
		expect(brief(plant(base))).toEqual([]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/publishing/uses-credits.ts":
						'import { creditsOf } from "./document-credits.ts";\nexport const x = creditsOf;\n',
					"packages/core/publishing/type.ts":
						'import type { creditsOf } from "./document-credits";\nexport type X = typeof creditsOf;\n',
					"packages/core/providers/uses-barrel.ts":
						'export * from "../publishing/index.ts";\n',
					"packages/core/providers/uses-folder.ts":
						'export * from "../publishing";\n',
					"packages/core/project/stages.ts":
						'import { creditsOf } from "../publishing/document-credits.ts";\nexport const x = creditsOf;\n',
				}),
			),
		).toEqual([
			"packages/core/project/stages.ts:1 core-capability-no-editor-transitive",
			"packages/core/providers/uses-barrel.ts:1 core-capability-no-editor-transitive",
			"packages/core/providers/uses-folder.ts:1 core-capability-no-editor-transitive",
			"packages/core/publishing/type.ts:1 core-capability-no-editor-transitive",
			"packages/core/publishing/uses-credits.ts:1 core-capability-no-editor-transitive",
		]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/publishing/credits.test.ts":
						'import { creditsOf } from "./document-credits.ts";\nexport const x = creditsOf;\n',
					"packages/core/commands/uses-barrel.ts":
						'import { review } from "../publishing/index.ts";\nexport const x = review;\n',
				}),
			),
		).toEqual([]);
		for (const b of CAPABILITY_EDITOR_BARRELS)
			expect(b.reason.length).toBeGreaterThan(10);
	});

	test("core-providers-registry-top: a providers file importing setup.ts fails (relative, with and without extension, type-only); the barrel, a test and a file outside providers do not", () => {
		const base = {
			"packages/core/package.json": '{"name": "@fishcut/core"}',
			"packages/core/providers/setup.ts":
				'import { m } from "./music/provider.ts";\nexport const createDefaultProviders = m;\nexport interface ProviderSet {}\n',
			"packages/core/providers/music/provider.ts": "export const m = 1;\n",
			"packages/core/providers/index.ts": 'export * from "./setup.ts";\n',
			"packages/core/providers/music/music.test.ts":
				'import { createDefaultProviders } from "../setup.ts";\nexport const x = createDefaultProviders;\n',
			"packages/core/commands/uses-setup.ts":
				'import { createDefaultProviders } from "../providers/setup.ts";\nexport const x = createDefaultProviders;\n',
		};
		expect(brief(plant(base))).toEqual([]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/providers/music/uses-setup.ts":
						'import { createDefaultProviders } from "../setup.ts";\nexport const x = createDefaultProviders;\n',
					"packages/core/providers/bare.ts":
						'import { createDefaultProviders } from "./setup";\nexport const x = createDefaultProviders;\n',
					"packages/core/providers/type.ts":
						'import type { ProviderSet } from "./setup.ts";\nexport type X = ProviderSet;\n',
				}),
			),
		).toEqual([
			"packages/core/providers/bare.ts:1 core-providers-registry-top",
			"packages/core/providers/music/uses-setup.ts:1 core-providers-registry-top",
			"packages/core/providers/type.ts:1 core-providers-registry-top",
		]);
		for (const i of PROVIDERS_REGISTRY_IMPORTERS)
			expect(i.reason.length).toBeGreaterThan(10);
	});

	test("core-document-no-capcut: a document file importing the CapCut module fails (relative, package name, type-only, barrel); a test file, a document sibling and the CapCut module importing document do not", () => {
		const base = {
			"packages/core/package.json": '{"name": "@fishcut/core"}',
			"packages/core/capcut/index.ts": "export const k = 1;\n",
			"packages/core/capcut/uses-document.ts":
				'import { d } from "../document/index.ts";\nexport const x = d;\n',
			"packages/core/document/index.ts": "export const d = 1;\n",
			"packages/core/kernel/index.ts": "export const kn = 1;\n",
		};
		expect(brief(plant(base))).toEqual([]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/document/rel.ts":
						'import { k } from "../capcut/index.ts";\nexport const x = k;\n',
					"packages/core/document/name.ts":
						'import { k } from "@fishcut/core/capcut/index.ts";\nexport const x = k;\n',
					"packages/core/document/type.ts":
						'import type { k } from "../capcut/index.ts";\nexport type X = typeof k;\n',
					"packages/core/document/barrel.ts":
						'export { k } from "../capcut";\n',
				}),
			),
		).toEqual([
			"packages/core/document/barrel.ts:1 core-document-no-capcut",
			"packages/core/document/name.ts:1 core-document-no-capcut",
			"packages/core/document/rel.ts:1 core-document-no-capcut",
			"packages/core/document/type.ts:1 core-document-no-capcut",
		]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/document/sibling.ts":
						'import { d } from "./index.ts";\nimport { kn } from "../kernel/index.ts";\nexport const x = d + kn;\n',
					"packages/core/document/x.test.ts":
						'import { k } from "../capcut/index.ts";\nexport const x = k;\n',
				}),
			),
		).toEqual([]);
	});

	test("core-templates-no-commands: a templates file importing the command engine fails (relative, package name, type-only, barrel); a test file, a templates sibling and commands importing templates do not", () => {
		const base = {
			"packages/core/package.json": '{"name": "@fishcut/core"}',
			"packages/core/commands/index.ts": "export const c = 1;\n",
			"packages/core/commands/uses-templates.ts":
				'import { t } from "../templates/index.ts";\nexport const x = t;\n',
			"packages/core/templates/index.ts": "export const t = 1;\n",
		};
		expect(brief(plant(base))).toEqual([]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/templates/rel.ts":
						'import { c } from "../commands/index.ts";\nexport const x = c;\n',
					"packages/core/templates/name.ts":
						'import { c } from "@fishcut/core/commands";\nexport const x = c;\n',
					"packages/core/templates/type.ts":
						'import type { c } from "../commands/index.ts";\nexport type X = typeof c;\n',
					"packages/core/templates/barrel.ts":
						'export { c } from "../commands";\n',
				}),
			),
		).toEqual([
			"packages/core/templates/barrel.ts:1 core-templates-no-commands",
			"packages/core/templates/name.ts:1 core-templates-no-commands",
			"packages/core/templates/rel.ts:1 core-templates-no-commands",
			"packages/core/templates/type.ts:1 core-templates-no-commands",
		]);
		expect(
			brief(
				plant({
					...base,
					"packages/core/templates/sibling.ts":
						'import { t } from "./index.ts";\nexport const x = t;\n',
					"packages/core/templates/sibling.test.ts":
						'import { c } from "../commands/index.ts";\nexport const x = c;\n',
				}),
			),
		).toEqual([]);
	});
});
