import { join } from "node:path";
import {
	defaultSnapshotRoot,
	newestSnapshot,
	verifySnapshot,
} from "../capcut-resources.ts";
import { type RoundTripTotals, roundTripAll } from "../capcut-roundtrip.ts";
import type { AcCheck } from "./types.ts";

// AC-1: a draft read, taken into the core document and written again is equal to its source, file by file.
// Two stages, both over every draft of the newest snapshot and every committed synthetic draft:
//   raw  - draft folder reader -> writer (packages/core/capcut/draft/draft-folder.ts)
//   core - reader -> core document (valid) -> JSON -> writer (packages/core/capcut/document.ts)
// PASS only when both stages give changed=0 lost_fields=0 and no draft failed.
export const SYNTHETIC_DIR = "packages/core/capcut/fixtures";

const bad = (t: RoundTripTotals) => t.changed + t.lostFields + t.errors;

export const ac1: AcCheck = async ({ root }) => {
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
	const snapDir = join(snapshot, "drafts");
	const synDir = join(root, SYNTHETIC_DIR);
	const raw = roundTripAll(snapDir, "raw");
	if (raw.drafts === 0)
		return {
			pass: false,
			summary: `snapshot ${snapshot} holds no draft folder`,
		};
	const core = roundTripAll(snapDir, "core");
	const synRaw = roundTripAll(synDir, "raw");
	const synCore = roundTripAll(synDir, "core");
	const changed = core.changed + synCore.changed;
	const lost = core.lostFields + synCore.lostFields;
	const numbers = `snapshot_files_verified=${verified.files} saved_by_9.8+=${verified.savedBy98} drafts=${core.drafts} synthetic=${synCore.drafts} files=${core.files + synCore.files} changed=${changed} lost_fields=${lost} canonical_only=${core.canonicalOnly + synCore.canonicalOnly} unsafe_numbers=${core.unsafeNumbers} no_codec=${raw.noCodec} errors=${core.errors + synCore.errors}`;
	const stages = `raw: changed=${raw.changed + synRaw.changed} lost_fields=${raw.lostFields + synRaw.lostFields} errors=${raw.errors + synRaw.errors}; core: changed=${changed} lost_fields=${lost} errors=${core.errors + synCore.errors}`;
	const summarize = (t: RoundTripTotals) =>
		Object.fromEntries(Object.entries(t).filter(([k]) => k !== "results"));
	const detail = {
		snapshot,
		verified,
		raw: { snapshot: summarize(raw), synthetic: summarize(synRaw) },
		core: { snapshot: summarize(core), synthetic: summarize(synCore) },
		problems: [raw, core, synRaw, synCore].flatMap((t, i) =>
			t.results
				.filter(
					(r) =>
						r.changed.length > 0 || r.lostFields > 0 || r.error !== undefined,
				)
				.map((r) => ({ stage: i % 2 === 0 ? "raw" : "core", ...r })),
		),
	};
	if (synCore.drafts === 0)
		return {
			pass: false,
			summary: `no synthetic drafts under ${synDir}`,
			detail,
		};
	if (bad(raw) + bad(core) + bad(synRaw) + bad(synCore) > 0)
		return {
			pass: false,
			summary: `round trip differs (${stages}): ${numbers}`,
			detail,
		};
	return { pass: true, summary: `stages=raw+core ${numbers}`, detail };
};
