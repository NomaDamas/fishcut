// The pinned HyperFrames as an addon (packages/core/addons/README.md): where the provider looks (the data folder's addon,
// then the developer install next to the pin) and what installHyperFrames does, over a pin folder copied into a temp
// folder and a fake `bun` that lays out what `bun install --frozen-lockfile` would. The real install is the manual
// check in the PR (it needs the network).
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	addonDir,
	hyperframesKey,
	programCliName,
} from "../../addons/index.ts";
import {
	GSAP_PIN,
	HYPERFRAMES_INSTALL_HINT,
	HYPERFRAMES_RUNTIME,
	hyperframesAddonDir,
	hyperframesInstall,
	hyperframesInstallDirs,
	hyperframesMissing,
	pinnedGsap,
} from "./hyperframes.ts";
import {
	HyperFramesInstallError,
	installHyperFrames,
} from "./hyperframes-install.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-hf-addon."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** The root gsap package carries the provider-pinned bytes (composition.test.ts checks that). */
const GSAP = createRequire(import.meta.url).resolve("gsap/dist/gsap.min.js");
const VERSION = JSON.parse(
	readFileSync(join(dirname(HYPERFRAMES_RUNTIME), "package.json"), "utf8"),
).dependencies.hyperframes as string;

/** A copy of the shipped pin folder (runtime.json, package.json, bun.lock) and an addons folder for it. */
function pinCopy(): { runtime: string; env: NodeJS.ProcessEnv } {
	const root = temp();
	const pin = join(root, "pin");
	mkdirSync(pin);
	for (const name of ["runtime.json", "package.json", "bun.lock"])
		copyFileSync(join(dirname(HYPERFRAMES_RUNTIME), name), join(pin, name));
	return {
		runtime: join(pin, "runtime.json"),
		env: { ...process.env, FISHCUT_ADDONS_DIR: join(root, "addons") },
	};
}

/** What `bun install` leaves in `dir`: the binary, the package's version and the GSAP file it ships. */
function layOut(dir: string, version = VERSION): void {
	const bin = join(dir, "node_modules/.bin/hyperframes");
	mkdirSync(dirname(bin), { recursive: true });
	writeFileSync(bin, "#!/bin/sh\n");
	const pkg = join(dir, "node_modules/hyperframes/package.json");
	mkdirSync(dirname(pkg), { recursive: true });
	writeFileSync(pkg, JSON.stringify({ name: "hyperframes", version }));
	const gsap = join(
		dir,
		`node_modules/hyperframes/dist/vendor/npm/gsap@${GSAP_PIN.version}/dist/gsap.min.js`,
	);
	mkdirSync(dirname(gsap), { recursive: true });
	copyFileSync(GSAP, gsap);
}

/** A fake bun: `install --frozen-lockfile` lays out an install in its cwd (or fails with FAKE_BUN_FAIL). */
function fakeBun(): string {
	const file = join(temp(), "bun");
	writeFileSync(
		file,
		`#!/bin/sh
[ "$1 $2" = "install --frozen-lockfile" ] || { echo "unexpected: $*" >&2; exit 9; }
[ -f package.json ] && [ -f bun.lock ] || { echo "no pin here" >&2; exit 8; }
[ -n "$FAKE_BUN_FAIL" ] && { echo "network down" >&2; exit 1; }
echo "$PWD" >> "$FAKE_BUN_CALLS"
mkdir -p node_modules/.bin node_modules/hyperframes "node_modules/hyperframes/dist/vendor/npm/gsap@${GSAP_PIN.version}/dist"
printf '#!/bin/sh\\n' > node_modules/.bin/hyperframes
printf '{"version":"%s"}' "$FAKE_BUN_VERSION" > node_modules/hyperframes/package.json
cp "${GSAP}" "node_modules/hyperframes/dist/vendor/npm/gsap@${GSAP_PIN.version}/dist/gsap.min.js"
`,
	);
	chmodSync(file, 0o755);
	return file;
}

describe("where the provider looks for the pinned HyperFrames", () => {
	test("the data folder's addon, keyed by the pin, comes before the developer install next to the pin", () => {
		const { runtime, env } = pinCopy();
		const key = hyperframesKey(dirname(runtime));
		expect(key).toStartWith(`${VERSION}-`);
		const addon = addonDir("hyperframes", key as string, env);
		expect(hyperframesAddonDir(runtime, env)).toBe(addon);
		expect(hyperframesInstallDirs(runtime, env)).toEqual([
			addon,
			dirname(runtime),
		]);
		expect(hyperframesInstall(runtime, ["bin", "gsap"], GSAP_PIN, env)).toBe(
			undefined,
		);
		layOut(dirname(runtime));
		expect(hyperframesInstall(runtime, ["bin"], GSAP_PIN, env)?.dir).toBe(
			dirname(runtime),
		);
		layOut(addon);
		const found = hyperframesInstall(runtime, ["bin", "gsap"], GSAP_PIN, env);
		expect(found?.dir).toBe(addon);
		expect(found?.bin).toBe(join(addon, "node_modules/.bin/hyperframes"));
		expect(pinnedGsap(runtime, GSAP_PIN, env)).toStartWith(addon);
	});

	test("an install of another hyperframes version does not count (a node_modules from before a version bump)", () => {
		const { runtime, env } = pinCopy();
		layOut(dirname(runtime), "0.0.1");
		layOut(hyperframesAddonDir(runtime, env) as string, "0.0.1");
		expect(hyperframesInstall(runtime, ["bin"], GSAP_PIN, env)).toBe(undefined);
		expect(hyperframesMissing(runtime, ["bin"], GSAP_PIN, env)).toContain(
			`(no node_modules/hyperframes ${VERSION})`,
		);
	});

	test("the reason names the addon folder and the install command, read at call time", () => {
		const { runtime, env } = pinCopy();
		const line = hyperframesMissing(runtime, ["bin"], GSAP_PIN, env);
		expect(line).toBe(
			`the pinned HyperFrames is not installed in ${hyperframesAddonDir(runtime, env)} (no node_modules/.bin/hyperframes); install it once with \`${HYPERFRAMES_INSTALL_HINT}\``,
		);
		// the program folder's own spelling (#2278): `fishcut` in fishcut.app, `./fishcut` in a checkout, which these tests run in
		expect(HYPERFRAMES_INSTALL_HINT).toBe(
			`${programCliName()} addons install hyperframes`,
		);
		expect(HYPERFRAMES_INSTALL_HINT).toBe(
			"./fishcut addons install hyperframes",
		);
		// another data folder (a daemon sets FISHCUT_DATA_DIR after its imports) is another addons folder
		const data = join(temp(), "data");
		const other: NodeJS.ProcessEnv = { ...process.env, FISHCUT_DATA_DIR: data };
		delete other.FISHCUT_ADDONS_DIR;
		expect(hyperframesAddonDir(runtime, other)).toStartWith(
			join(data, "addons", "hyperframes"),
		);
	});
});

describe("installHyperFrames", () => {
	test("installs into the addon folder through a temp folder, then finds it and does not run bun again", () => {
		const { runtime, env } = pinCopy();
		const calls = join(temp(), "calls");
		const bun = fakeBun();
		const run = {
			...env,
			FAKE_BUN_CALLS: calls,
			FAKE_BUN_VERSION: VERSION,
		};
		const first = installHyperFrames({ runtime, env: run, bun });
		expect(first.installed).toBe(true);
		expect(first.dir).toBe(hyperframesAddonDir(runtime, env) as string);
		expect(
			hyperframesInstall(runtime, ["bin", "gsap"], GSAP_PIN, env)?.dir,
		).toBe(first.dir);
		// bun ran in a temp folder next to the addon, never in the pin folder
		const ran = readFileSync(calls, "utf8").trim().split("\n");
		expect(ran).toHaveLength(1);
		expect(dirname(ran[0] as string)).toBe(realpathSync(dirname(first.dir)));
		expect(existsSync(join(dirname(runtime), "node_modules"))).toBe(false);
		expect(readdirSync(dirname(first.dir))).toEqual([basename(first.dir)]);
		const again = installHyperFrames({ runtime, env: run, bun });
		expect(again).toEqual({ dir: first.dir, installed: false, log: "" });
		expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
	});

	test("a failed or wrong install leaves nothing behind", () => {
		const { runtime, env } = pinCopy();
		const bun = fakeBun();
		const calls = join(temp(), "calls");
		const target = hyperframesAddonDir(runtime, env) as string;
		expect(() =>
			installHyperFrames({
				runtime,
				env: { ...env, FAKE_BUN_CALLS: calls, FAKE_BUN_FAIL: "1" },
				bun,
			}),
		).toThrow(
			/bun install --frozen-lockfile failed \(exit 1\): .*network down/,
		);
		expect(() =>
			installHyperFrames({
				runtime,
				env: { ...env, FAKE_BUN_CALLS: calls, FAKE_BUN_VERSION: "0.0.1" },
				bun,
			}),
		).toThrow(HyperFramesInstallError);
		expect(existsSync(target)).toBe(false);
		expect(readdirSync(dirname(target))).toEqual([]);
	});

	test("an addon folder that does not hold the pin is reported and left as it is", () => {
		const { runtime, env } = pinCopy();
		const target = hyperframesAddonDir(runtime, env) as string;
		mkdirSync(target, { recursive: true });
		writeFileSync(join(target, "mine"), "keep");
		expect(() => installHyperFrames({ runtime, env, bun: fakeBun() })).toThrow(
			/exists but does not hold the pinned HyperFrames .*left as it is/,
		);
		expect(readFileSync(join(target, "mine"), "utf8")).toBe("keep");
	});
});
