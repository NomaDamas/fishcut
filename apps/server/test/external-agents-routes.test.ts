// `GET /api/external-agents` (#2591): the socket and this computer's window get it, a proxied request and the remote
// address do not, and it writes nothing. The daemon runs in its own Bun process with an isolated HOME.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = `
import {join} from "node:path";
import {readdirSync,readFileSync} from "node:fs";
import {DiscoveryRegistry} from "./packages/core/discovery/index.ts";
import {Daemon} from "./apps/server/src/daemon.ts";
const home=process.env.HOME;
const ORIGIN="https://fishcut.example.ts.net";
const daemon=new Daemon({dataDir:join(home,"data"),socket:join(home,"d.sock"),publicUrl:ORIGIN,gitSha:"test",channelSync:{auto:false},discoveryRegistry:new DiscoveryRegistry()});
await daemon.start();
const token=JSON.parse(readFileSync(join(home,"data","daemon.json"),"utf8")).token;
const P="/api/external-agents";
const answer=async(r)=>{const body=await r.json();return {status:r.status,code:body.error?.code,agents:body.agents};};
const auth={authorization:"Bearer "+token};
const before=readdirSync(home).sort();
const out={};
out.socket=await fetch("http://localhost"+P,{unix:daemon.socketPath}).then(answer);
out.window=await fetch(daemon.url+P,{headers:auth}).then(answer);
out.proxied=await fetch(daemon.url+P,{headers:{...auth,"x-forwarded-for":"100.64.0.2"}}).then(answer);
out.remote=await fetch(daemon.url+P,{headers:{host:new URL(ORIGIN).host}}).then(answer);
out.wrote=JSON.stringify(readdirSync(home).sort())!==JSON.stringify(before);
console.log(JSON.stringify(out));
await daemon.stop();
`;

test("the socket and this computer's window read the agents; nobody else does", () => {
	const home = mkdtempSync(join(tmpdir(), "fc-agents-routes-"));
	try {
		const run = Bun.spawnSync([process.execPath, "-e", SCRIPT], {
			cwd: join(import.meta.dir, "../../.."),
			env: {
				HOME: home,
				PI_CODING_AGENT_DIR: join(home, "pi"),
				PI_OFFLINE: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
				PATH: process.env.PATH,
			},
		});
		expect(run.exitCode, run.stderr.toString()).toBe(0);
		const out = JSON.parse(
			run.stdout.toString().trim().split("\n").pop() ?? "",
		);
		for (const caller of [out.socket, out.window]) {
			expect(caller.status).toBe(200);
			expect(caller.agents[0]).toMatchObject({
				id: "claude-code",
				name: "Claude Code",
				state: "missing",
				link: "~/.claude/skills/fishcut",
			});
			expect(caller.agents.at(-1)).toMatchObject({ id: "other" });
		}
		for (const caller of [out.proxied, out.remote])
			expect(caller).toEqual({ status: 403, code: "remote_route_forbidden" });
		expect(out.wrote).toBe(false);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}, 30_000);
