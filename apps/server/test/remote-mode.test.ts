// #1812: the remote mode (#1637) the daemon last ran with is kept in the data folder and read back by a start that
// names nothing. The rule is one function: a value that is given (flag, then environment) wins, an empty public URL
// is the way back to local mode, and what is not given comes from the last remote start.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { Daemon } from "../src/daemon.ts";
import {
	REMOTE_FILE,
	readRemoteMode,
	resolveStartAddress,
} from "../src/remote-mode.ts";

const URL_A = "https://fishcut.example.ts.net:8444";
const URL_B = "https://other.example.ts.net";
const saved = { public_url: URL_A, host: "127.0.0.1", port: 58817 };

describe("resolveStartAddress", () => {
	// 9fd104744: independently override or inherit each address part; clearing the public URL
	// discards the saved endpoint, while an explicit zero port remains an explicit choice.
	test("generated explicit and inherited startup addresses follow remote mode", () => {
		for (const previous of [undefined, saved]) {
			for (const publicUrl of [undefined, "", URL_B]) {
				for (const port of [undefined, "0", "53000"]) {
					for (const host of [undefined, "localhost"]) {
						const remote =
							publicUrl === undefined
								? previous?.public_url
								: publicUrl || undefined;
						const inherited = remote !== undefined ? previous : undefined;
						expect(
							resolveStartAddress({ publicUrl, port, host }, previous),
						).toEqual({
							publicUrl: remote,
							port: port === undefined ? (inherited?.port ?? 0) : Number(port),
							host: host ?? inherited?.host ?? "127.0.0.1",
							inherited: publicUrl === undefined && previous !== undefined,
						});
					}
				}
			}
		}
	});
	test("nothing given and nothing saved: a local daemon on a free port", () => {
		expect(resolveStartAddress({}, undefined)).toEqual({
			host: "127.0.0.1",
			port: 0,
			publicUrl: undefined,
			inherited: false,
		});
	});

	test("what is given is what runs", () => {
		expect(
			resolveStartAddress(
				{ host: "0.0.0.0", port: "9000", publicUrl: URL_B },
				undefined,
			),
		).toEqual({
			host: "0.0.0.0",
			port: 9000,
			publicUrl: URL_B,
			inherited: false,
		});
	});

	test("nothing given, a saved remote mode: all three come back", () => {
		expect(resolveStartAddress({}, saved)).toEqual({
			host: "127.0.0.1",
			port: 58817,
			publicUrl: URL_A,
			inherited: true,
		});
	});

	test("a port given with a saved remote mode: the saved URL, the new port", () => {
		expect(resolveStartAddress({ port: "9000" }, saved)).toEqual({
			host: "127.0.0.1",
			port: 9000,
			publicUrl: URL_A,
			inherited: true,
		});
	});

	test("a new public URL given: it wins, the port that is not given is the saved one", () => {
		expect(resolveStartAddress({ publicUrl: URL_B }, saved)).toEqual({
			host: "127.0.0.1",
			port: 58817,
			publicUrl: URL_B,
			inherited: false,
		});
	});

	test("an empty public URL is the way back to local mode: the saved port is not used either", () => {
		expect(resolveStartAddress({ publicUrl: "" }, saved)).toEqual({
			host: "127.0.0.1",
			port: 0,
			publicUrl: undefined,
			inherited: false,
		});
		// a port named next to it is still the port
		expect(
			resolveStartAddress({ publicUrl: "", port: "9000" }, saved).port,
		).toBe(9000);
	});

	test("a given port of 0 is a given value, not 'nothing'", () => {
		expect(resolveStartAddress({ port: "0" }, saved).port).toBe(0);
	});
});

describe("readRemoteMode", () => {
	const roots: string[] = [];
	const temp = () => {
		const root = mkdtempSync(join("/tmp", "fc-remote."));
		roots.push(root);
		return root;
	};
	afterEach(() => {
		for (const r of roots.splice(0))
			rmSync(r, { recursive: true, force: true });
	});

	test("no file: nothing saved, nothing logged", () => {
		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			expect(readRemoteMode(temp())).toBeUndefined();
			expect(log).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
		}
	});

	test.each([
		["not JSON", "{nope"],
		["no public_url", JSON.stringify({ host: "127.0.0.1", port: 1 })],
		[
			"a public_url that is not an origin",
			JSON.stringify({ ...saved, public_url: "https://x.example/path" }),
		],
		["a port that is not a port", JSON.stringify({ ...saved, port: 70000 })],
		["a host that is not text", JSON.stringify({ ...saved, host: 4 })],
	])("%s: local mode and one log line naming the file", (_name, text) => {
		const root = temp();
		writeFileSync(join(root, REMOTE_FILE), text);
		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			expect(readRemoteMode(root)).toBeUndefined();
			expect(log).toHaveBeenCalledTimes(1);
			expect(String(log.mock.calls[0]?.[0])).toContain(REMOTE_FILE);
			expect(String(log.mock.calls[0]?.[0])).toContain("local mode");
		} finally {
			log.mockRestore();
		}
	});

	test("a good file is read back as written", () => {
		const root = temp();
		writeFileSync(
			join(root, REMOTE_FILE),
			JSON.stringify({ schema: "fishcut.remote-mode", ...saved }),
		);
		expect(readRemoteMode(root)).toEqual(saved);
	});
});

describe("the daemon writes the mode it runs with", () => {
	const roots: string[] = [];
	const daemons: Daemon[] = [];
	const launch = (
		root: string,
		options: { publicUrl?: string; port?: number },
	) => {
		const daemon = new Daemon({
			dataDir: join(root, "data"),
			projectsRoot: join(root, "projects"),
			gitSha: "test",
			...options,
		});
		daemons.push(daemon);
		daemon.start();
		return daemon;
	};
	afterEach(async () => {
		for (const d of daemons.splice(0)) await d.stop();
		for (const r of roots.splice(0))
			rmSync(r, { recursive: true, force: true });
	});
	const root = () => {
		const r = mkdtempSync(join("/tmp", "fc-remote."));
		roots.push(r);
		return r;
	};

	// 859c1e465: the desktop opens a local launch URL for every configured public origin.
	test("desktop launch stays on the bound loopback port across public hostnames and ports", async () => {
		for (const host of ["host.example.invalid", "phone.example.invalid"]) {
			for (const port of ["", ":8443"]) {
				const publicUrl = `https://${host}${port}`;
				const d = launch(root(), { publicUrl, port: 0 });
				const reply = await fetch("http://localhost/api/launch-url", {
					unix: d.socketPath,
				} as RequestInit);
				const address = (await reply.json()) as {
					url: string;
					public_url: string;
				};
				const local = new URL(address.url);
				// b6350cb71, b88c5e2cd, b9abaff02: authorized launch responses name the
				// window launch key only. Keep the long-lived daemon credential out of every URL.
				const session = JSON.parse(
					readFileSync(join(d.dataDir, "daemon.json"), "utf8"),
				) as { token: string };
				expect([...local.searchParams.keys()]).toEqual(["key"]);
				expect(local.searchParams.get("key") === session.token).toBe(false);
				expect(address.public_url).toBe(publicUrl);
				expect(local.origin).toBe(d.url);
				expect(local.pathname).toBe("/launch");
				await d.stop();
			}
		}
	});
	test("remote mode: remote.json (0600) holds URL, host and the port asked for; stop keeps it; a local start removes it", async () => {
		const r = root();
		const first = launch(r, { publicUrl: URL_A, port: 0 });
		const file = join(r, "data", REMOTE_FILE);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
			public_url: URL_A,
			host: "127.0.0.1",
			port: 0,
		});
		// the answer a client (and a person) reads
		expect(first.health()).toMatchObject({
			public_url: URL_A,
			program_root: PROGRAM_ROOT,
			// how the page names a command (#2351): this program folder is a checkout
			cli: { name: "./fishcut", menu: null },
		});
		await first.stop();
		expect(existsSync(file)).toBe(true);

		const local = launch(r, {});
		expect(existsSync(file)).toBe(false);
		expect(local.health()).toMatchObject({ public_url: null });
	});

	test("an unwritable data folder entry does not stop the daemon", async () => {
		const r = root();
		// a directory where the file goes: the write fails, the start does not
		mkdirSync(join(r, "data", REMOTE_FILE), { recursive: true });
		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			const daemon = launch(r, { publicUrl: URL_A });
			expect(daemon.publicUrl).toBe(URL_A);
			expect(
				log.mock.calls.some((c) => String(c[0]).includes(REMOTE_FILE)),
			).toBe(true);
		} finally {
			log.mockRestore();
		}
	});
});
