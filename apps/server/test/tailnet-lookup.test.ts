// The Tailscale CLI lookup (tailnet-lookup.ts, #2155) against a stub CLI: what it parses, that it answers nothing it
// cannot prove, that a hung or missing CLI is a refusal and never a hang, and that a burst costs one process.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	cliEnv,
	TailnetLookupError,
	TailscaleCli,
	tailscaleCandidates,
} from "../src/tailnet-lookup.ts";

// Synthetic values only (no real login, device or address of a tailnet).
const STATUS = {
	Self: { ID: "nSelfTest0CNTRL", UserID: 4242, HostName: "test-mac" },
	User: {
		"4242": { ID: 4242, LoginName: "owner@example.com", DisplayName: "Owner" },
	},
};
const whoisOf = (over: Record<string, unknown> = {}) => ({
	Node: {
		StableID: "nPhoneTest1CNTRL",
		ComputedName: "test-phone",
		Name: "test-phone.example.ts.net.",
		...over,
	},
	UserProfile: { LoginName: "owner@example.com" },
});

const dirs: string[] = [];
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A CLI that answers from files in its folder and writes down each call (its TERM and arguments). */
function stub() {
	const dir = mkdtempSync(join("/tmp", "fc-tailscale."));
	dirs.push(dir);
	const bin = join(dir, "tailscale");
	writeFileSync(
		bin,
		`#!/bin/sh
D='${dir}'
if [ -f "$D/hang" ]; then echo $$ > "$D/pid"; fi
echo "$TERM|$*" >> "$D/calls"
if [ -f "$D/hang" ]; then exec sleep 30; fi
if [ -f "$D/slow" ]; then sleep 0.3; fi
case "$1" in
  status) [ -f "$D/status.json" ] || { echo "failed to connect to local Tailscale service for owner@example.com" >&2; exit 2; }; cat "$D/status.json" ;;
  whois) [ -f "$D/whois-$3.json" ] || { echo "peer not found" >&2; exit 1; }; cat "$D/whois-$3.json" ;;
  *) exit 64 ;;
esac
`,
	);
	chmodSync(bin, 0o755);
	return {
		dir,
		bin,
		put: (name: string, body: unknown) =>
			writeFileSync(
				join(dir, name),
				typeof body === "string" ? body : JSON.stringify(body),
			),
		touch: (name: string) => writeFileSync(join(dir, name), ""),
		calls: () =>
			existsSync(join(dir, "calls"))
				? readFileSync(join(dir, "calls"), "utf8").trim().split("\n")
				: [],
	};
}

const envFor = (bin: string): NodeJS.ProcessEnv => ({
	PATH: "/usr/bin:/bin",
	FISHCUT_TAILSCALE_BIN: bin,
});

describe("what the CLI says", () => {
	test("the owner is the login of the Self node's user, and a device is its StableID, name and login", async () => {
		const cli = stub();
		cli.put("status.json", STATUS);
		cli.put("whois-100.64.0.11.json", whoisOf());
		const lookup = new TailscaleCli({ env: envFor(cli.bin) });
		expect(await lookup.owner()).toBe("owner@example.com");
		expect(await lookup.whois("100.64.0.11")).toEqual({
			id: "nPhoneTest1CNTRL",
			name: "test-phone",
			login: "owner@example.com",
		});
		expect(cli.calls()).toEqual([
			"dumb|status --json",
			"dumb|whois --json 100.64.0.11",
		]);
	});

	test("the name falls back to the first label of the node name, then to the id", async () => {
		const cli = stub();
		cli.put("whois-100.64.0.11.json", whoisOf({ ComputedName: "" }));
		cli.put(
			"whois-100.64.0.12.json",
			whoisOf({ ComputedName: undefined, Name: "" }),
		);
		const lookup = new TailscaleCli({ env: envFor(cli.bin) });
		expect((await lookup.whois("100.64.0.11"))?.name).toBe("test-phone");
		expect((await lookup.whois("100.64.0.12"))?.name).toBe("nPhoneTest1CNTRL");
	});

	test("an address the tailnet does not know is undefined, and so is an answer without an id or a login", async () => {
		const cli = stub();
		cli.put("whois-100.64.0.12.json", whoisOf({ StableID: "" }));
		cli.put("whois-100.64.0.13.json", {
			Node: { StableID: "nX" },
			UserProfile: {},
		});
		const lookup = new TailscaleCli({ env: envFor(cli.bin) });
		expect(await lookup.whois("100.64.0.99")).toBeUndefined();
		expect(await lookup.whois("100.64.0.12")).toBeUndefined();
		expect(await lookup.whois("100.64.0.13")).toBeUndefined();
		// a status without a Self user does not name an owner
		cli.put("status.json", { Self: {}, User: {} });
		expect(await lookup.owner()).toBeUndefined();
	});

	test("control characters of a name are dropped and a long one is cut", async () => {
		const cli = stub();
		cli.put(
			"whois-100.64.0.11.json",
			whoisOf({ ComputedName: `bad\u0000\nname${"x".repeat(300)}` }),
		);
		const device = await new TailscaleCli({ env: envFor(cli.bin) }).whois(
			"100.64.0.11",
		);
		expect(device?.name.startsWith("badname")).toBe(true);
		expect(device?.name.length).toBe(100);
	});
});

describe("a link to the CLI (#2920)", () => {
	/** A CLI that dies like the macOS app's binary unless it is started by its own path, and a link to it. */
	function linked(folder: string) {
		const cli = stub();
		cli.put("status.json", STATUS);
		const real = join(cli.dir, folder, "Tailscale");
		mkdirSync(join(cli.dir, folder), { recursive: true });
		writeFileSync(
			real,
			`#!/bin/sh
echo "$0" >> '${cli.dir}/started'
case "$0" in */${folder}/Tailscale) ;; *) kill -TRAP $$ ;; esac
exec '${cli.bin}' "$@"
`,
		);
		chmodSync(real, 0o755);
		const link = join(cli.dir, "link");
		symlinkSync(real, link);
		return {
			link,
			started: () =>
				readFileSync(join(cli.dir, "started"), "utf8").trim().split("\n"),
		};
	}

	test("a link into an app bundle is started by the path inside the bundle", async () => {
		const { link, started } = linked("Test.app/Contents/MacOS");
		const lookup = new TailscaleCli({ candidates: () => [link] });
		expect(await lookup.owner()).toBe("owner@example.com");
		expect(started()[0]).toEndWith("/Test.app/Contents/MacOS/Tailscale");
	});

	test("any other link is started as it is, and a CLI that dies is not called slow", async () => {
		const { link, started } = linked("lib");
		const lookup = new TailscaleCli({ candidates: () => [link] });
		await expect(lookup.owner()).rejects.toThrow(
			"the Tailscale CLI died (SIGTRAP)",
		);
		expect(started()).toEqual([link]);
	});
});

describe("what it never does", () => {
	test("only an address is put on the command line", async () => {
		const cli = stub();
		const lookup = new TailscaleCli({ env: envFor(cli.bin) });
		for (const bad of [
			"",
			"-h",
			"--json",
			"100.64.0.11 100.64.0.12",
			"a.example.ts.net",
			"100.64.0.11;ls",
		])
			await expect(lookup.whois(bad)).rejects.toBeInstanceOf(
				TailnetLookupError,
			);
		expect(cli.calls()).toEqual([]);
	});

	test("a CLI that fails, prints something else, or is missing refuses", async () => {
		const cli = stub();
		const lookup = new TailscaleCli({ env: envFor(cli.bin) });
		// status exits 2 without its file
		await expect(lookup.owner()).rejects.toBeInstanceOf(TailnetLookupError);
		cli.put("whois-100.64.0.11.json", "this is not json");
		await expect(lookup.whois("100.64.0.11")).rejects.toBeInstanceOf(
			TailnetLookupError,
		);
		const missing = new TailscaleCli({
			candidates: () => ["/nonexistent/tailscale"],
		});
		await expect(missing.owner()).rejects.toBeInstanceOf(TailnetLookupError);
		await expect(missing.whois("100.64.0.11")).rejects.toBeInstanceOf(
			TailnetLookupError,
		);
	});

	test("a CLI that hangs is killed and refuses at the time limit", async () => {
		const cli = stub();
		cli.touch("hang");
		const lookup = new TailscaleCli({
			env: envFor(cli.bin),
			timeoutMs: 1500,
		});
		const started = performance.now();
		await expect(lookup.owner()).rejects.toThrow("did not answer in time");
		expect(performance.now() - started).toBeLessThan(5000);
		const pid = Number(readFileSync(join(cli.dir, "pid"), "utf8"));
		expect(pid).toBeGreaterThan(0);
		// the process is gone (kill with signal 0 only tests that it exists)
		await Bun.sleep(100);
		expect(() => process.kill(pid, 0)).toThrow();
	});

	test("the CLI is given a TERM when the daemon has none, its own when it has one, and not the daemon's keys", async () => {
		const cli = stub();
		cli.put("status.json", STATUS);
		await new TailscaleCli({ env: envFor(cli.bin) }).owner();
		await new TailscaleCli({
			env: { ...envFor(cli.bin), TERM: "xterm-256color" },
		}).owner();
		expect(cli.calls().map((c) => c.split("|")[0])).toEqual([
			"dumb",
			"xterm-256color",
		]);
		const env = cliEnv({
			PATH: "/usr/bin",
			HOME: "/tmp/test-home",
			TS_DEBUG: "1",
			OPENROUTER_API_KEY: "secret",
			FISHCUT_TOKEN: "secret",
		});
		expect(env).toEqual({
			PATH: "/usr/bin",
			HOME: "/tmp/test-home",
			TS_DEBUG: "1",
			TERM: "dumb",
		});
	});

	test("the override comes first among the places the CLI is looked for", () => {
		expect(tailscaleCandidates({ FISHCUT_TAILSCALE_BIN: "/tmp/mine" })[0]).toBe(
			"/tmp/mine",
		);
		expect(tailscaleCandidates({})).toContain(
			"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
		);
	});
});

describe("cost", () => {
	test("a burst of the same question starts one process, a later one reuses the answer, and an old answer is asked again", async () => {
		const cli = stub();
		cli.put("whois-100.64.0.11.json", whoisOf());
		cli.touch("slow");
		let clock = 1_000_000;
		const lookup = new TailscaleCli({
			env: envFor(cli.bin),
			now: () => clock,
		});
		const answers = await Promise.all(
			Array.from({ length: 8 }, () => lookup.whois("100.64.0.11")),
		);
		expect(new Set(answers.map((a) => a?.id)).size).toBe(1);
		expect(cli.calls()).toHaveLength(1);
		clock += 10_000;
		await lookup.whois("100.64.0.11");
		expect(cli.calls()).toHaveLength(1);
		clock += 60_000;
		await lookup.whois("100.64.0.11");
		expect(cli.calls()).toHaveLength(2);
	});

	test("a failure and an unknown address are asked again soon, not after the long time", async () => {
		const cli = stub();
		let clock = 1_000_000;
		const lookup = new TailscaleCli({
			env: envFor(cli.bin),
			now: () => clock,
		});
		await expect(lookup.owner()).rejects.toBeInstanceOf(TailnetLookupError);
		await expect(lookup.owner()).rejects.toBeInstanceOf(TailnetLookupError);
		expect(cli.calls()).toHaveLength(1);
		cli.put("status.json", STATUS);
		clock += 4000;
		expect(await lookup.owner()).toBe("owner@example.com");
		// a device that has just joined the tailnet
		expect(await lookup.whois("100.64.0.11")).toBeUndefined();
		cli.put("whois-100.64.0.11.json", whoisOf());
		clock += 4000;
		expect((await lookup.whois("100.64.0.11"))?.id).toBe("nPhoneTest1CNTRL");
	});

	test("only a few processes run at once; the rest refuse instead of queueing", async () => {
		const cli = stub();
		cli.touch("slow");
		const lookup = new TailscaleCli({ env: envFor(cli.bin) });
		const settled = await Promise.allSettled(
			Array.from({ length: 10 }, (_, n) => lookup.whois(`100.64.1.${n + 1}`)),
		);
		const refused = settled.filter(
			(r) =>
				r.status === "rejected" &&
				String((r.reason as Error).message).includes("too many"),
		);
		expect(refused.length).toBe(6);
		expect(cli.calls()).toHaveLength(4);
	});
});

test("a status that failed says the exit code and the CLI's words, without the login", async () => {
	const lookup = new TailscaleCli({ env: envFor(stub().bin) });
	await expect(lookup.owner()).rejects.toThrow(
		"the Tailscale CLI could not read status (exit 2: failed to connect to local Tailscale service for <account>)",
	);
});
