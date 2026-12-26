import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { zeroCounts } from "@fishcut/core/capcut";
import {
	classifyFile,
	countClasses,
	countsLine,
	defaultCacheRoots,
	defaultSnapshotRoot,
	isDocumented,
	newestSnapshot,
	unsupportedRows,
	verifySnapshot,
} from "../capcut-resources.ts";
import { defaultDraftsDir } from "./ac-2-pipeline.ts";
import type { AcCheck } from "./types.ts";

// AC-3: every resource of every draft of the newest snapshot gets one of the four classes (0 unclassified, no unknown
// kind, no dangling reference), and every not-supported record is documented in docs/capcut/unsupported.md (a row of
// its feature that names its kind and gives a reason). The snapshot is read only after it matches its manifest. The
// test drafts of the CapCut folder are classified too: `unsupported-probe` must show each of its expected
// not-supported features, every other test draft none (docs/capcut/test-set.md). Totals per class are the numbers.
const PROBE_TAG = "unsupported-probe";
const TESTSET = "scripts/capcut-proof/testset/testset.json";

export const ac3: AcCheck = async ({ root }) => {
	const snapshotRoot = defaultSnapshotRoot();
	const snapshot = newestSnapshot(snapshotRoot);
	if (!snapshot)
		return {
			pass: false,
			summary: `no snapshot with manifest.json under ${snapshotRoot} (python3 -I scripts/capcut-proof/snapshot.py --out-root <folder>)`,
		};
	const verified = verifySnapshot(snapshot);
	if (!verified.ok)
		return {
			pass: false,
			summary: `snapshot ${snapshot} does not match its manifest: ${verified.problems.join("; ")}`,
			detail: { snapshot, verified },
		};
	const draftsDir = join(snapshot, "drafts");
	const files = existsSync(draftsDir)
		? readdirSync(draftsDir)
				.sort()
				.map((n) => join(draftsDir, n, "draft_info.json"))
				.filter((f) => existsSync(f))
		: [];
	if (files.length === 0)
		return {
			pass: false,
			summary: `snapshot ${snapshot} holds no draft_info.json`,
		};
	const docFile = join(root, "docs/capcut/unsupported.md");
	if (!existsSync(docFile))
		return { pass: false, summary: "docs/capcut/unsupported.md is missing" };
	const rows = unsupportedRows(readFileSync(docFile, "utf8"));

	const roots = defaultCacheRoots();
	const totals = zeroCounts();
	let unclassified = 0;
	let dangling = 0;
	const undocumented = new Map<string, number>();
	const entries: {
		draft: string;
		kind: string;
		id: string;
		type: string;
		role: string;
		feature: string;
		reason: string;
		ref: string;
	}[] = [];
	for (const f of files) {
		const r = classifyFile(f, { cacheRoots: roots });
		unclassified += r.unclassified;
		dangling += r.dangling;
		const c = countClasses(r.records);
		for (const k of Object.keys(c) as (keyof typeof c)[]) totals[k] += c[k];
		for (const rec of r.records) {
			if (rec.class !== "not-supported") continue;
			entries.push({
				draft: basename(dirname(f)),
				kind: rec.kind,
				id: rec.id,
				type: rec.type,
				role: rec.role,
				feature: rec.feature,
				reason: rec.reason,
				ref: rec.ref,
			});
			if (!isDocumented(rows, rec))
				undocumented.set(
					`${rec.kind}|${rec.feature}`,
					(undocumented.get(`${rec.kind}|${rec.feature}`) ?? 0) + 1,
				);
		}
	}

	const probeProblems = classifyTestDrafts(root, roots);
	const numbers = `snapshot_files_verified=${verified.files} drafts=${files.length} ${countsLine(totals)} unclassified=${unclassified} dangling=${dangling} test_drafts=${probeProblems.checked}`;
	const detail = {
		snapshot,
		verified,
		...totals,
		unclassified,
		dangling,
		undocumented: Object.fromEntries(undocumented),
		// the same entries grouped by kind and reason (for docs/capcut/unsupported.md), then each one
		by_kind: groupCount(entries),
		not_supported: entries,
		test_drafts: probeProblems,
	};
	const problems: string[] = [];
	if (unclassified > 0)
		problems.push(
			`${unclassified} unclassified resources (unknown kinds included)`,
		);
	if (dangling > 0)
		problems.push(`${dangling} references to resources that do not exist`);
	if (undocumented.size > 0)
		problems.push(
			`not-supported without a row in docs/capcut/unsupported.md: ${[...undocumented.keys()].join(", ")}`,
		);
	problems.push(...probeProblems.problems);
	if (problems.length > 0)
		return {
			pass: false,
			summary: `${problems.join("; ")}; ${numbers}`,
			detail,
		};
	return { pass: true, summary: numbers, detail };
};

/**
 * The test drafts of the CapCut folder (testset.json): `unsupported-probe` must come out with each expected feature
 * as not-supported, every other draft with no not-supported record at all.
 */
export function classifyTestDrafts(
	root: string,
	cacheRoots: readonly string[],
	draftsRoot: string = defaultDraftsDir(),
): { checked: number; problems: string[] } {
	const spec = JSON.parse(readFileSync(join(root, TESTSET), "utf8")) as {
		drafts: {
			tag: string;
			name: string;
			features: string[];
			allowed_not_supported?: string[];
		}[];
	};
	const problems: string[] = [];
	let checked = 0;
	for (const d of spec.drafts) {
		const info = join(draftsRoot, d.name, "draft_info.json");
		if (!existsSync(info)) {
			problems.push(`test draft ${d.name} is not in ${draftsRoot}`);
			continue;
		}
		checked++;
		const r = classifyFile(info, { cacheRoots });
		if (r.unclassified > 0 || r.dangling > 0)
			problems.push(
				`${d.name}: unclassified=${r.unclassified} dangling=${r.dangling}`,
			);
		const found = new Set(
			r.records
				.filter((x) => x.class === "not-supported")
				.map((x) => x.feature),
		);
		const allowed = new Set(d.allowed_not_supported ?? []);
		if (d.tag === PROBE_TAG) {
			const lacking = d.features.filter((f) => !found.has(f));
			if (lacking.length > 0)
				problems.push(
					`${d.name} lacks the expected not-supported features ${lacking.join(", ")}`,
				);
		} else {
			const unexpected = [...found].filter((f) => !allowed.has(f));
			if (unexpected.length > 0)
				problems.push(
					`${d.name} has not-supported records (${unexpected.join(", ")}); allowed for this fixture: ${[...allowed].join(", ") || "none"}`,
				);
			const missing = [...allowed].filter((f) => !found.has(f));
			if (missing.length > 0)
				problems.push(
					`${d.name} is missing its declared not-supported records ${missing.join(", ")}`,
				);
		}
	}
	return { checked, problems };
}

/** `<kind> | <feature> | <reason>` -> number of entries. */
function groupCount(
	entries: readonly { kind: string; feature: string; reason: string }[],
): { [group: string]: number } {
	const out: { [group: string]: number } = {};
	for (const e of entries) {
		const key = `${e.kind} | ${e.feature} | ${e.reason}`;
		out[key] = (out[key] ?? 0) + 1;
	}
	return out;
}
