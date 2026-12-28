// Records the AC-5 "CapCut opened it" evidence (`<research root>/capcut-augment/opened.json`) for the draft of one AC-5
// run, with the hash of the generation inputs that made it (apps/cli/src/capcut-proof/ac-5-inputs.ts). Run it after
// CapCut 9.8.0 opened that draft; the steps are in scripts/capcut-proof/README.md, "AC-5".
//
//   bun scripts/capcut-proof/record-opened.ts --report .capcut-proof/<timestamp>/ac-5.json --screenshot <absolute png>
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { researchRoot } from "../../packages/core/research-root.ts";
import {
	OPENED_FILE,
	recordOpenedEvidence,
} from "../../apps/cli/src/capcut-proof/ac-5.ts";

const ROOT = resolve(import.meta.dir, "../..");
const { values } = parseArgs({
	options: {
		report: { type: "string" },
		screenshot: { type: "string" },
	},
});
if (!values.report || !values.screenshot) {
	console.error(
		"usage: bun scripts/capcut-proof/record-opened.ts --report .capcut-proof/<timestamp>/ac-5.json --screenshot <absolute png>",
	);
	process.exit(2);
}
try {
	const evidence = recordOpenedEvidence({
		root: ROOT,
		researchDir: researchRoot(ROOT),
		report: resolve(values.report),
		screenshot: values.screenshot,
	});
	console.log(
		`recorded ${resolve(researchRoot(ROOT), OPENED_FILE)}: draft_sha256=${evidence.draft_sha256} inputs_sha256=${evidence.inputs_sha256}`,
	);
} catch (e) {
	console.error(`record-opened: ${(e as Error).message}`);
	process.exit(1);
}
