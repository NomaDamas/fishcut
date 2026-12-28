// The UI-system proof drives the real editor through the real daemon and a pinned headless Chromium. Row 1 records
// the repeatable harness boundary. Later rows add the exact AX contract and expand the keyboard scenarios.

import { afterAll, describe, setDefaultTimeout } from "bun:test";
import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import axe from "axe-core";
import type { Page } from "playwright";
import { PNG } from "pngjs";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { fillOpenExisting, openEditorPage } from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";

setDefaultTimeout(120_000);

const ROOT = join(import.meta.dir, "fixtures/ui-system-ax");
const CONTRACT_PATH = join(ROOT, "contract.json");
const BASELINE_DIR = join(ROOT, "baseline");
const PERFORMANCE_BASELINE_PATH = join(ROOT, "performance-baseline.json");
const temps: string[] = [];

afterAll(() => {
	for (const path of temps) rmSync(path, { recursive: true, force: true });
});

interface AXValue {
	value?: unknown;
}

interface AXProperty {
	name?: string;
	value?: AXValue;
}

interface RawAXNode {
	ignored?: boolean;
	role?: AXValue;
	name?: AXValue;
	description?: AXValue;
	value?: AXValue;
	properties?: AXProperty[];
}

export interface AXSnapshotNode {
	role: string;
	name: string;
	description?: string;
	selected?: boolean;
	checked?: boolean | "mixed";
	disabled?: boolean;
	expanded?: boolean;
	focused?: boolean;
	orientation?: string;
	value?: string;
}

interface ContractState {
	id: string;
	requiredRoles: string[];
	focus?: string;
	liveIncludes?: string;
	requiredNodes?: ContractNode[];
}

interface ContractNode {
	role: string;
	name?: string;
	nameIncludes?: string;
	descriptionIncludes?: string;
	selected?: boolean;
	checked?: boolean | "mixed";
	disabled?: boolean;
	expanded?: boolean;
	value?: string;
}

interface Contract {
	schema: string;
	viewport: { width: number; height: number };
	states: ContractState[];
}

function axValue(value: AXValue | undefined): unknown {
	return value?.value;
}

function propertyOf(node: RawAXNode, name: string): unknown {
	return axValue(
		node.properties?.find((property) => property.name === name)?.value,
	);
}

function stringValue(value: unknown): string | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Removes Chromium node ids and preserves the semantic fields the contract reviews. */
export function normalizeAXTree(nodes: RawAXNode[]): AXSnapshotNode[] {
	const roles = new Set([
		"RootWebArea",
		"alert",
		"banner",
		"button",
		"dialog",
		"grid",
		"gridcell",
		"group",
		"list",
		"listbox",
		"main",
		"navigation",
		"option",
		"region",
		"row",
		"slider",
		"status",
		"tab",
		"tabpanel",
		"tablist",
		"textbox",
		"tree",
		"treeitem",
	]);
	return nodes.flatMap((node) => {
		if (node.ignored || !roles.has(String(axValue(node.role) ?? ""))) return [];
		const role = String(axValue(node.role));
		const out: AXSnapshotNode = {
			role,
			name: String(axValue(node.name) ?? ""),
		};
		const description = stringValue(axValue(node.description));
		if (description) out.description = description;
		const selected = propertyOf(node, "selected");
		if (typeof selected === "boolean") out.selected = selected;
		const checked = propertyOf(node, "checked");
		if (checked === true || checked === false || checked === "mixed")
			out.checked = checked;
		const disabled = propertyOf(node, "disabled");
		if (typeof disabled === "boolean") out.disabled = disabled;
		const expanded = propertyOf(node, "expanded");
		if (typeof expanded === "boolean") out.expanded = expanded;
		const focused = propertyOf(node, "focused");
		if (typeof focused === "boolean") out.focused = focused;
		const orientation = stringValue(propertyOf(node, "orientation"));
		if (orientation) out.orientation = orientation;
		const value = stringValue(axValue(node.value));
		if (value) out.value = value;
		return [out];
	});
}

async function axSnapshot(page: Page): Promise<AXSnapshotNode[]> {
	const session = await page.context().newCDPSession(page);
	try {
		await session.send("Accessibility.enable");
		const result = await session.send("Accessibility.getFullAXTree");
		return normalizeAXTree((result.nodes ?? []) as RawAXNode[]);
	} finally {
		await session.detach().catch(() => {});
	}
}

async function runAxe(
	page: Page,
): Promise<{ violations: unknown[]; incomplete: unknown[] }> {
	await page.addScriptTag({ url: "/ui-system-ax-axe.js" });
	return page.evaluate(async () => {
		const runner = (
			globalThis as typeof globalThis & {
				axe?: {
					run: (
						context: Document,
						options: unknown,
					) => Promise<{ violations: unknown[]; incomplete: unknown[] }>;
				};
			}
		).axe;
		if (!runner) throw new Error("axe-core did not load in Chromium");
		return runner.run(document, {
			runOnly: {
				type: "rule",
				values: ["aria-roles", "aria-valid-attr", "button-name", "tabindex"],
			},
		});
	});
}

function rgbaPixels(buffer: Buffer): Uint8Array {
	const image = PNG.sync.read(buffer);
	const rgb = new Uint8Array(image.width * image.height * 3);
	for (let i = 0, j = 0; i < image.data.length; i += 4) {
		rgb[j++] = image.data[i] ?? 0;
		rgb[j++] = image.data[i + 1] ?? 0;
		rgb[j++] = image.data[i + 2] ?? 0;
	}
	return rgb;
}

function pixelMetrics(
	a: Uint8Array,
	b: Uint8Array,
): { meanAbs: number; maxAbs: number } {
	assert.equal(a.length, b.length, "screenshots must have the same dimensions");
	let total = 0;
	let max = 0;
	for (let i = 0; i < a.length; i++) {
		const difference = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
		total += difference;
		max = Math.max(max, difference);
	}
	return { meanAbs: total / a.length, maxAbs: max };
}

function p95(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return (
		sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ??
		0
	);
}

type VisualMode = "light" | "dark" | "high-contrast" | "reduced-motion";

async function openFixture(dashboard: Page, projectDir: string) {
	await fillOpenExisting({ page: dashboard } as never, projectDir);
	const page = await openEditorPage(dashboard, () =>
		dashboard.getByTestId("project-open").click(),
	);
	await page.getByTestId("editor").waitFor();
	const id = await page.getByTestId("editor").getAttribute("data-project-id");
	if (!id) throw new Error("fixture editor did not expose a project id");
	await page.locator('[data-testid="timeline"] .tl-seg').first().waitFor();
	return { id, page };
}

async function captureState(
	page: Page,
	state: ContractState,
	outDir: string,
): Promise<AXSnapshotNode[]> {
	const tree = await axSnapshot(page);
	const roles = new Set(tree.map((node) => node.role));
	const missing = state.requiredRoles.filter((role) => !roles.has(role));
	assert.deepEqual(
		missing,
		[],
		`${state.id} is missing AX roles: ${missing.join(", ")}`,
	);
	for (const expected of state.requiredNodes ?? []) {
		const found = tree.find((node) => {
			if (node.role !== expected.role) return false;
			if (expected.name !== undefined && node.name !== expected.name)
				return false;
			if (
				expected.nameIncludes !== undefined &&
				!node.name.includes(expected.nameIncludes)
			)
				return false;
			if (
				expected.descriptionIncludes !== undefined &&
				!(node.description ?? "").includes(expected.descriptionIncludes)
			)
				return false;
			for (const key of [
				"selected",
				"checked",
				"disabled",
				"expanded",
				"value",
			] as const) {
				if (expected[key] !== undefined && node[key] !== expected[key])
					return false;
			}
			return true;
		});
		assert.ok(found, `${state.id} missing AX node ${JSON.stringify(expected)}`);
	}
	if (state.liveIncludes !== undefined) {
		const live = await page.getByTestId("timeline-announcement").textContent();
		assert.ok(
			live?.includes(state.liveIncludes),
			`${state.id} live announcement did not include ${state.liveIncludes}`,
		);
	}
	writeFileSync(
		join(outDir, `${state.id}.ax.json`),
		`${JSON.stringify(tree, null, 2)}\n`,
	);
	return tree;
}

async function assertFocus(page: Page, expected: string): Promise<void> {
	const actual = await page.evaluate(() => {
		const element = document.activeElement as HTMLElement | null;
		if (!element) return "";
		return (
			element.dataset.testid ??
			element.dataset.segmentId ??
			element.id ??
			element.getAttribute("aria-label") ??
			""
		);
	});
	assert.equal(
		actual,
		expected,
		`${expected} should be the active AX focus target`,
	);
}

describe("Fishcut editor UI system AX harness", () => {
	browserTest(
		"runs the six-state AX, axe, screenshot and performance proof",
		async () => {
			const contract = JSON.parse(
				readFileSync(CONTRACT_PATH, "utf8"),
			) as Contract;
			assert.equal(contract.schema, "fishcut-ui-system-ax/1");
			assert.equal(contract.states.length, 6);
			const tmp = join(
				Bun.env.TMPDIR ?? "/tmp",
				`fishcut-ui-system-ax-${Date.now()}`,
			);
			mkdirSync(tmp, { recursive: true });
			temps.push(tmp);
			const projectDir = join(tmp, "project");
			writeFixtureProject(projectDir);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			mkdirSync(outDir, { recursive: true });
			const browser = await openBrowser({
				outDir,
				viewport: contract.viewport,
				timeoutMs: 10_000,
			});
			try {
				const dashboard = browser.page;
				await browser.context.route("**/ui-system-ax-axe.js", (route) =>
					route.fulfill({
						body: axe.source,
						contentType: "application/javascript",
					}),
				);
				await dashboard.goto(await daemon.launchUrl());
				const { page, id: projectId } = await openFixture(
					dashboard,
					projectDir,
				);
				const snapshots: Record<string, AXSnapshotNode[]> = {};
				await page.getByTestId("editor").focus();
				await assertFocus(page, "editor");
				snapshots["editor-default"] = await captureState(
					page,
					contract.states[0] as ContractState,
					outDir,
				);

				const media = page.getByTestId("rail-media");
				await media.focus();
				await page.keyboard.press("ArrowRight");
				await assertFocus(page, "rail-audio");
				snapshots["tool-tabs"] = await captureState(
					page,
					contract.states[1] as ContractState,
					outDir,
				);
				assert.equal(
					await page.getByTestId("tool-tabs").getAttribute("data-focus-model"),
					"roving",
					"tool tabs use the roving focus contract",
				);
				assert.equal(
					await page
						.locator('[role="tabpanel"][aria-labelledby="tool-tab-audio"]')
						.getAttribute("aria-hidden"),
					"false",
					"the selected tool panel is exposed",
				);
				assert.equal(
					await page
						.locator('[role="tabpanel"][aria-labelledby="tool-tab-media"]')
						.getAttribute("aria-hidden"),
					"true",
					"the inactive tool panel is hidden from AX",
				);
				await page.getByTestId("rail-audio").focus();
				await page.keyboard.press("Home");
				await assertFocus(page, "rail-media");
				await page.keyboard.press("End");
				await assertFocus(page, "rail-review");
				await page.getByTestId("rail-media").click();
				await page.getByTestId("bin-list").focus();
				await assertFocus(page, "bin-list");
				snapshots.collection = await captureState(
					page,
					contract.states[2] as ContractState,
					outDir,
				);
				await page.keyboard.press("End");
				await until(
					async () =>
						(await page
							.getByTestId("bin-list")
							.getAttribute("aria-activedescendant")) === "bin-option-clip",
					"collection active descendant",
				);
				assert.equal(
					await page
						.getByTestId("bin-list")
						.getAttribute("aria-activedescendant"),
					"bin-option-clip",
					"End moves the collection active descendant",
				);
				await page.keyboard.press("Enter");
				assert.equal(
					await page.getByTestId("bin-card-clip").getAttribute("aria-selected"),
					"true",
					"Enter selects the active collection option",
				);
				assert.equal(
					await page.getByTestId("bin-list").getAttribute("data-virtualized"),
					"prefix-window",
					"media collection keeps a deterministic virtual window",
				);

				await page.getByTestId("timeline").focus();
				await assertFocus(page, "timeline");
				snapshots["timeline-grid"] = await captureState(
					page,
					contract.states[3] as ContractState,
					outDir,
				);
				const playhead = page.getByTestId("playhead");
				await playhead.focus();
				const playheadBefore = Number(
					await playhead.getAttribute("data-time-us"),
				);
				await page.keyboard.press("ArrowRight");
				await until(
					async () =>
						Number(await playhead.getAttribute("data-time-us")) >
						playheadBefore,
					"playhead keyboard step",
				);
				assert.match(
					(await page.getByTestId("timeline-announcement").textContent()) ?? "",
					/재생 헤드를/,
				);
				const readCaption = async () => {
					const response = (await daemon.json(
						`/api/projects/${projectId}`,
					)) as {
						doc: {
							tracks: {
								segments: { id: string; at_us: number; duration_us: number }[];
							}[];
						};
					};
					return response.doc.tracks
						.flatMap((track) => track.segments)
						.find((segment) => segment.id === "seg-caption");
				};
				const caption = page.locator(
					'[data-testid="timeline"] .tl-seg[data-segment-id="seg-caption"]',
				);
				const beforeKeyboard = await readCaption();
				assert.ok(beforeKeyboard, "caption exists before keyboard edit");
				await caption.focus();
				await page.keyboard.press("Shift+ArrowRight");
				const moved = await until(async () => {
					const current = await readCaption();
					return current && current.at_us > beforeKeyboard.at_us
						? current
						: undefined;
				}, "keyboard move to reach the daemon");
				assert.ok(
					moved.at_us > beforeKeyboard.at_us,
					"Shift+ArrowRight moves the clip by a frame",
				);
				assert.match(
					(await page.getByTestId("timeline-announcement").textContent()) ?? "",
					/옮겼습니다/,
				);
				await caption.focus();
				await page.keyboard.press("Alt+ArrowLeft");
				const trimmed = await until(async () => {
					const current = await readCaption();
					return current && current.at_us < moved.at_us ? current : undefined;
				}, "keyboard trim to reach the daemon");
				assert.ok(
					trimmed.at_us < moved.at_us,
					"Alt+ArrowLeft trims the clip start",
				);
				await page
					.locator(
						'[data-testid="timeline"] .tl-seg[data-segment-id="seg-caption"]',
					)
					.click();
				await until(
					async () => (await page.getByTestId("inspector").count()) > 0,
					"inspector",
				);
				await page.getByTestId("inspector").focus();
				await assertFocus(page, "inspector");
				snapshots["inspector-selection"] = await captureState(
					page,
					contract.states[4] as ContractState,
					outDir,
				);
				await until(
					async () =>
						(await page.getByTestId("preview-object-list").count()) > 0,
					"preview object collection",
				);
				const objectList = page.getByTestId("preview-object-list");
				await objectList.focus();
				await assertFocus(page, "preview-object-list");
				// the caption is selected but the playhead is before it, so it is not drawn: there is no option to name
				const active = await objectList.getAttribute("aria-activedescendant");
				assert.ok(
					active === null ||
						(await page.locator(`[id="${active}"]`).count()) === 1,
					"preview object collection never names an option that does not exist",
				);
				assert.equal(
					await page
						.locator('[role="tabpanel"][aria-label="선택한 개체 속성"]')
						.count(),
					1,
					"inspector groups controls for the selected object",
				);

				await page.getByTestId("canvas-size").click();
				await page.getByRole("dialog").waitFor();
				await page.getByTestId("project-settings-name").focus();
				await assertFocus(page, "project-settings-name");
				snapshots.dialog = await captureState(
					page,
					contract.states[5] as ContractState,
					outDir,
				);
				await page.keyboard.press("Escape");

				const axeResult = await runAxe(page);
				writeFileSync(
					join(outDir, "axe.json"),
					`${JSON.stringify(axeResult, null, 2)}\n`,
				);
				assert.equal(
					axeResult.violations.length,
					0,
					`axe violations: ${JSON.stringify(axeResult.violations)}`,
				);

				// The compositor canvas is intentionally excluded from this shell regression. Its decoded video frame can
				// advance between two screenshots even while the editor is paused. The final row adds a separate preview
				// fixture with a frame-specific oracle.
				await page.addStyleTag({
					content: ".workspace-canvas { visibility: hidden !important; }",
				});
				const first = await page.screenshot();
				const second = await page.screenshot();
				const same = pixelMetrics(rgbaPixels(first), rgbaPixels(second));
				await page.evaluate(() => {
					document.documentElement.dataset.uiSystemFault = "screenshot-control";
					document.body.style.filter = "hue-rotate(90deg)";
				});
				const control = await page.screenshot();
				const fault = pixelMetrics(rgbaPixels(first), rgbaPixels(control));
				const tolerance = {
					meanAbs: Math.max(0.25, same.meanAbs * 1.25 + 0.05),
					maxAbs: 8,
				};
				assert.ok(
					same.meanAbs <= tolerance.meanAbs,
					`repeat screenshot noise ${same.meanAbs} exceeds ${tolerance.meanAbs}`,
				);
				assert.ok(
					fault.meanAbs > tolerance.meanAbs,
					`deliberate screenshot fault ${fault.meanAbs} was accepted`,
				);
				writeFileSync(
					join(outDir, "screenshot.json"),
					`${JSON.stringify({ viewport: contract.viewport, repeat: same, control: fault, tolerance }, null, 2)}\n`,
				);
				await page.evaluate(() => {
					document.body.style.filter = "";
					delete document.documentElement.dataset.uiSystemFault;
				});

				const modeReports: Record<string, unknown> = {};
				for (const mode of [
					"light",
					"dark",
					"high-contrast",
					"reduced-motion",
				] as VisualMode[]) {
					await page.emulateMedia({
						colorScheme: mode === "dark" ? "dark" : "light",
						reducedMotion:
							mode === "reduced-motion" ? "reduce" : "no-preference",
						contrast: mode === "high-contrast" ? "more" : "no-preference",
					});
					await page.evaluate((current) => {
						document.documentElement.dataset.theme =
							current === "dark" ? "dark" : "light";
						document.documentElement.dataset.contrast =
							current === "high-contrast" ? "high" : "normal";
						document.documentElement.dataset.motion =
							current === "reduced-motion" ? "reduced" : "normal";
					}, mode);
					// at the end of what fades: the select boxes' colours take --dur to reach the other theme's (#2930)
					const image = await page.screenshot({ animations: "disabled" });
					const baseline = join(BASELINE_DIR, `${mode}.png`);
					if (process.env.UI_SYSTEM_AX_UPDATE_BASELINE === "1") {
						mkdirSync(BASELINE_DIR, { recursive: true });
						writeFileSync(baseline, image);
					}
					assert.ok(
						existsSync(baseline),
						`missing committed screenshot baseline for ${mode}`,
					);
					const diff = pixelMetrics(
						rgbaPixels(image),
						rgbaPixels(readFileSync(baseline)),
					);
					assert.ok(
						diff.meanAbs <= 1,
						`${mode} screenshot meanAbs ${diff.meanAbs} exceeds tolerance 1`,
					);
					const tokens = await page.evaluate(() => {
						const style = getComputedStyle(document.documentElement);
						return {
							focus: style.getPropertyValue("--focus-ring").trim(),
							selection: style.getPropertyValue("--selection-fill").trim(),
							duration: style.getPropertyValue("--dur").trim(),
						};
					});
					if (mode === "reduced-motion") assert.equal(tokens.duration, "0s");
					modeReports[mode] = { diff, tokens, baseline };
				}
				await page.emulateMedia({
					colorScheme: "light",
					reducedMotion: "no-preference",
					contrast: "no-preference",
				});
				await page.evaluate(() => {
					document.documentElement.dataset.theme = "light";
					document.documentElement.dataset.contrast = "normal";
					document.documentElement.dataset.motion = "normal";
				});
				writeFileSync(
					join(outDir, "modes.json"),
					`${JSON.stringify(modeReports, null, 2)}\n`,
				);

				const firstInteractive: number[] = [];
				const keyboardResponse: number[] = [];
				for (let i = 0; i < 5; i++) {
					const started = performance.now();
					await page.reload();
					await page.getByTestId("editor").waitFor();
					firstInteractive.push(performance.now() - started);
					const keyStarted = performance.now();
					await page.keyboard.press("Tab");
					await until(
						async () =>
							page.evaluate(() => document.activeElement !== document.body),
						"keyboard focus",
					);
					keyboardResponse.push(performance.now() - keyStarted);
				}
				const performanceReport = {
					chromium: browser.chromiumVersion,
					projectId,
					runs: firstInteractive.map((firstMs, i) => ({
						firstInteractiveMs: firstMs,
						keyboardResponseMs: keyboardResponse[i],
					})),
					p95: {
						firstInteractiveMs: p95(firstInteractive),
						keyboardResponseMs: p95(keyboardResponse),
					},
				};
				const updatePerformanceBaseline =
					process.env.UI_SYSTEM_AX_UPDATE_PERF_BASELINE === "1";
				const performanceBaseline =
					!updatePerformanceBaseline && existsSync(PERFORMANCE_BASELINE_PATH)
						? (JSON.parse(readFileSync(PERFORMANCE_BASELINE_PATH, "utf8")) as {
								p95: { firstInteractiveMs: number; keyboardResponseMs: number };
							})
						: null;
				if (performanceBaseline) {
					const firstLimit = performanceBaseline.p95.firstInteractiveMs * 1.1;
					const keyboardLimit =
						performanceBaseline.p95.keyboardResponseMs * 1.1;
					assert.ok(
						performanceReport.p95.firstInteractiveMs <= firstLimit,
						`first-interactive p95 ${performanceReport.p95.firstInteractiveMs} exceeds 110% baseline ${firstLimit}`,
					);
					assert.ok(
						performanceReport.p95.keyboardResponseMs <= keyboardLimit,
						`keyboard p95 ${performanceReport.p95.keyboardResponseMs} exceeds 110% baseline ${keyboardLimit}`,
					);
				}
				(performanceReport as Record<string, unknown>).baseline =
					performanceBaseline;
				if (updatePerformanceBaseline)
					writeFileSync(
						PERFORMANCE_BASELINE_PATH,
						`${JSON.stringify(performanceReport, null, 2)}\n`,
					);
				writeFileSync(
					join(outDir, "performance.json"),
					`${JSON.stringify(performanceReport, null, 2)}\n`,
				);
				writeFileSync(
					join(outDir, "report.json"),
					`${JSON.stringify({ chromium: browser.chromiumVersion, states: Object.keys(snapshots), axe: "PASS", screenshot: { shell: "PASS", modes: Object.keys(modeReports) }, performance: performanceReport.p95 }, null, 2)}\n`,
				);
				console.log(`PASS ui-system-ax/chromium ${browser.chromiumVersion}`);
				console.log(
					`PASS ui-system-ax/ax ${Object.keys(snapshots).length} normalized states`,
				);
				console.log(`PASS ui-system-ax/axe 0 violations`);
				console.log(
					`PASS ui-system-ax/screenshot repeat meanAbs ${same.meanAbs.toFixed(3)}, control meanAbs ${fault.meanAbs.toFixed(3)}`,
				);
				console.log(
					`PASS ui-system-ax/modes ${Object.keys(modeReports).join(", ")}`,
				);
				console.log(
					`PASS ui-system-ax/performance p95 first-interactive ${performanceReport.p95.firstInteractiveMs.toFixed(2)}ms, keyboard ${performanceReport.p95.keyboardResponseMs.toFixed(2)}ms`,
				);
				if (performanceBaseline)
					console.log("PASS ui-system-ax/performance-baseline within 110%");
			} finally {
				await browser.close();
				await daemon.stop();
			}
		},
	);
});
