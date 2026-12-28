import { afterEach, expect, test } from "bun:test";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

const roots: string[] = [];
afterEach(() => {
	for (const dir of roots.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const secrets = [
	"META_APP_ID",
	"META_CONFIG_ID",
	"META_APP_SECRET",
	"TIKTOK_CLIENT_KEY",
	"TIKTOK_CLIENT_SECRET",
	"STATE_KEY",
];
const business = ["TIKTOK_BUSINESS_APP_ID", "TIKTOK_BUSINESS_APP_SECRET"];
function run(
	exit: number,
	output: string,
	command = "secrets",
	businessNames = business,
) {
	const dir = mkdtempSync("/tmp/fc-relay-deploy-test-");
	roots.push(dir);
	const stub = (name: string, script: string) => {
		const path = join(dir, name);
		writeFileSync(path, `#!/bin/sh\n${script}\n`);
		chmodSync(path, 0o700);
	};
	stub(
		"agents-env",
		`
 if [ "$1" = "--local" ]; then shift; fi
 if [ "$1" = "ls" ]; then
  printf '%s\\n' CLOUDFLARE_EMAIL CLOUDFLARE_API_KEY META_APP_ID META_CONFIG_ID META_APP_SECRET TIKTOK_CLIENT_KEY TIKTOK_CLIENT_SECRET FISHCUT_RELAY_STATE_KEY ${businessNames.join(" ")}
  exit 0
 fi
 while [ "$1" != "--" ]; do shift; done
 shift
 exec "$@"
 `,
	);
	stub(
		"bun",
		`
 shift
 if [ "$1" = "whoami" ]; then printf '%s\\n' 'You are logged in with an account key'; exit 0; fi
 if [ "$1" != "secret" ] || [ "$2" != "put" ]; then exit 99; fi
 cat >/dev/null
 printf '%s\\n' "$3" >>"$TEST_CALLS"
 printf '%s\\n' "$TEST_OUTPUT"
 exit "$TEST_UPLOAD_EXIT"
 `,
	);
	writeFileSync(join(dir, "calls"), "");
	const result = Bun.spawnSync(
		["/bin/bash", join(import.meta.dir, "../scripts/deploy.sh"), command],
		{
			env: {
				PATH: `${dir}:/usr/bin:/bin`,
				FISHCUT_RELAY_ENV_DIR: dir,
				TEST_CALLS: join(dir, "calls"),
				TEST_OUTPUT: output,
				TEST_UPLOAD_EXIT: String(exit),
				...Object.fromEntries(
					[...secrets, ...businessNames, "FISHCUT_RELAY_STATE_KEY"].map(
						(name) => [name, "fixture-secret-never-print"],
					),
				),
			},
		},
	);
	return {
		code: result.exitCode,
		output: result.stdout.toString() + result.stderr.toString(),
		calls: readFileSync(join(dir, "calls"), "utf8")
			.trim()
			.split("\n")
			.filter(Boolean),
	};
}

// 34d5808d8 (#1178): in the stubbed uploader, process exit status determines whether the next item is attempted.
test.each([0, 1, 7, 42])(
	"stub uploader exit %i is independent of display wording",
	(code) => {
		for (const output of [
			"",
			"unmatched diagnostic",
			"ERROR in display text",
		]) {
			const result = run(code, output);
			expect(result.code, output).toBe(code);
			expect(result.calls).toEqual(
				code === 0 ? secrets : [secrets[0] as string],
			);
			expect(result.output).not.toContain("fixture-secret-never-print");
		}
	},
	15_000,
);
test("failed secret upload preserves exit 9 and does not attempt later secrets", () => {
	for (const output of ["ERROR upload rejected", "unmatched diagnostic"]) {
		const got = run(9, output);
		expect(got.code).toBe(9);
		expect(got.calls).toEqual(["META_APP_ID"]);
		expect(got.output).toContain("FAIL uploading Worker secret META_APP_ID");
		expect(got.output).not.toContain("fixture-secret-never-print");
	}
});

test("Business enrollment checks the pair first and never rewrites Login Kit or Meta secrets", () => {
	const missing = run(0, "", "business-secrets", ["TIKTOK_BUSINESS_APP_ID"]);
	expect(missing.code).not.toBe(0);
	expect(missing.calls).toEqual([]);
	expect(missing.output).toContain("TIKTOK_BUSINESS_APP_SECRET");
	expect(run(0, "", "check-business").calls).toEqual([]);
	const enrolled = run(0, "Success", "business-secrets");
	expect(enrolled.code).toBe(0);
	expect(enrolled.calls).toEqual(business);
	expect(enrolled.output).not.toContain("fixture-secret-never-print");
	const failed = run(9, "", "business-secrets");
	expect(failed.code).toBe(9);
	expect(failed.calls).toEqual(["TIKTOK_BUSINESS_APP_ID"]);
	expect(run(0, "", "secrets", []).calls).toEqual(secrets);
}, 15_000);

test("successful upload without matching display output continues through every secret", () => {
	const got = run(0, "unmatched diagnostic");
	expect(got.code).toBe(0);
	expect(got.calls).toEqual(secrets);
	expect(got.output).not.toContain("unmatched diagnostic");
	expect(got.output).not.toContain("fixture-secret-never-print");
});
