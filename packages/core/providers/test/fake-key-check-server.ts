// A fake of the services' FREE key-check addresses on 127.0.0.1 (glossary 연결 확인), for tests: no real service is called.
// Each route accepts one key (header or query) the way the real one does. A wrong key gets 401 and an ECHO of the key
// it received, so a test can see that a check result never carries a server's text. `mode` makes the calls fail the
// way a real service can. What came in is recorded WITHOUT the key value.
export type FakeCheckMode = "ok" | "server_error" | "rate_limit" | "slow";

export interface FakeCheckRequest {
	readonly path: string;
	readonly method: string;
	readonly authorized: boolean;
}

export interface FakeCheckServer {
	readonly url: string;
	readonly requests: FakeCheckRequest[];
	mode: FakeCheckMode;
	stop(): void;
}

/** `accepts`: path -> the key that path takes; the header or query it reads is named by `where`. */
export function startFakeKeyCheckServer(
	accepts: { readonly [path: string]: string },
	where: {
		readonly [path: string]: {
			header?: string;
			prefix?: string;
			query?: string;
		};
	},
): FakeCheckServer {
	const requests: FakeCheckRequest[] = [];
	const state = { mode: "ok" as FakeCheckMode };
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			const rule = where[url.pathname];
			const want = accepts[url.pathname];
			if (!rule || want === undefined)
				return new Response("no", { status: 404 });
			const got = rule.header
				? (req.headers.get(rule.header) ?? "").replace(rule.prefix ?? "", "")
				: (url.searchParams.get(rule.query ?? "") ?? "");
			const authorized = got === want;
			requests.push({ path: url.pathname, method: req.method, authorized });
			if (state.mode === "slow") await new Promise((r) => setTimeout(r, 5000));
			if (state.mode === "server_error")
				return new Response(`boom ${got}`, { status: 500 });
			if (state.mode === "rate_limit")
				return new Response("slow down", { status: 429 });
			if (!authorized) return new Response(`bad key ${got}`, { status: 401 });
			return Response.json({ ok: true });
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		requests,
		get mode() {
			return state.mode;
		},
		set mode(m: FakeCheckMode) {
			state.mode = m;
		},
		stop: () => void server.stop(true),
	};
}
