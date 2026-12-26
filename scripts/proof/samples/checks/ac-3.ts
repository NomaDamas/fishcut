// Sample for the runner: the dependency-direction check rejects a bad import planted in a copy of the real tree.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkTree } from "../../lib/check-deps.ts";

const root = resolve(import.meta.dir, "../../../..");
const work = join(process.env.FISHCUT_PROOF_WORK ?? ".", "tree");
for (const dir of ["apps", "packages"]) {
	cpSync(join(root, dir), join(work, dir), {
		recursive: true,
		filter: (src) => !src.includes("node_modules"),
	});
}
if (checkTree(work).violations.length > 0) {
	console.log("the copy of the real tree is not clean before planting");
	process.exit(1);
}
mkdirSync(join(work, "apps/server"), { recursive: true });
writeFileSync(join(work, "apps/server/main.ts"), "export const main = 1;\n");
const entry = join(work, "packages/core/index.ts");
writeFileSync(
	entry,
	`${readFileSync(entry, "utf8")}import { main } from "../../apps/server/main.ts";\n`,
);
const planted = checkTree(work).violations;
if (planted.length !== 1 || planted[0]?.rule !== "packages-no-apps") {
	console.log(
		`planted import not rejected as expected (${planted.length} violations)`,
	);
	process.exit(1);
}
console.log(
	`planted import rejected: ${planted[0].file}:${planted[0].line} ${planted[0].rule}`,
);
