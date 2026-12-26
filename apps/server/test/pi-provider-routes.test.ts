// Pi providers change on the Unix socket only (#2464, which replaced the window exception of #2378). The daemon runs in
// its own Bun process with an isolated HOME and Pi agent directory: a developer's providers, keys and environment must
// not take part, and nothing is fetched. The port is asked as the Mac's window (cookie-less loopback + the daemon's
// token) and as the remote address.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = `
import {join} from "node:path";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {DiscoveryRegistry} from "./packages/core/discovery/index.ts";
import {Daemon} from "./apps/server/src/daemon.ts";
globalThis.fetch=((real)=>(input,init)=>{
	const url=String(input?.url??input);
	if(!url.startsWith("http://localhost")&&!url.startsWith("http://127.0.0.1"))throw Error("unexpected network");
	return real(input,init);
})(globalThis.fetch);
const home=process.env.HOME;
const ORIGIN="https://fishcut.example.ts.net";
const daemon=new Daemon({dataDir:join(home,"data"),socket:join(home,"d.sock"),publicUrl:ORIGIN,gitSha:"test",channelSync:{auto:false},discoveryRegistry:new DiscoveryRegistry()});
await daemon.start();
const token=JSON.parse(readFileSync(join(home,"data","daemon.json"),"utf8")).token;
const model=[{id:"m1",name:"m1",input:["text"],context_window:128000,max_tokens:16384}];
const api="openai-completions";
const answer=async(r)=>{const body=await r.json().catch(()=>({}));return {status:r.status,code:body.error?.code,providers:body.providers?.map((p)=>({id:p.id,base_url:p.base_url,configured:p.configured}))};};
const socket=(method,path,body)=>fetch("http://localhost"+path,{method,...(body===undefined?{}:{body:JSON.stringify(body)}),unix:daemon.socketPath}).then(answer);
const window=(method,path,body)=>fetch(daemon.url+path,{method,headers:{authorization:"Bearer "+token,...(body===undefined?{}:{"content-type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})}).then(answer);
const remote=(method,path,body)=>fetch(daemon.url+path,{method,headers:{host:new URL(ORIGIN).host,...(body===undefined?{}:{"content-type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})}).then(answer);
const P="/api/agent/providers";
const modelsPath=join(process.env.PI_CODING_AGENT_DIR,"models.json");
const authPath=join(process.env.PI_CODING_AGENT_DIR,"auth.json");
const stored=()=>JSON.stringify([existsSync(modelsPath)?readFileSync(modelsPath,"utf8"):null,existsSync(authPath)?readFileSync(authPath,"utf8"):null]);
const out={};
// the socket registers a keyed provider, a header secret and an environment key without a window rule in the way
out.create=await socket("POST",P,{id:"gateway",base_url:"http://127.0.0.1:9/a",api,api_key:"stored-secret",models:model});
out.createEnv=await socket("POST",P,{id:"envkey",base_url:"http://127.0.0.1:9/a",api,api_key:"$FISHCUT_TEST_KEY",models:model});
const before=stored();
// the port refuses to change a provider, with the window's token: nothing is written
out.windowCreate=await window("POST",P,{id:"intruder",base_url:"http://127.0.0.1:9/a",api,api_key:"window-secret",models:model});
out.windowRepoint=await window("POST",P,{id:"gateway",base_url:"http://127.0.0.1:9/b"});
out.windowRepointNewKey=await window("POST",P,{id:"gateway",base_url:"http://127.0.0.1:9/b",api_key:"window-secret"});
out.windowClear=await window("POST",P,{id:"anthropic",clear_api_key:true,base_url:"http://127.0.0.1:9/b"});
out.windowRemove=await window("DELETE",P+"/gateway");
out.remoteCreate=await remote("POST",P,{id:"intruder",base_url:"http://127.0.0.1:9/a",api,models:model});
out.remoteRemove=await remote("DELETE",P+"/gateway");
out.unchanged=stored()===before;
// the window still reads the list, the remote address does not
out.windowList=await window("GET",P);
out.remoteList=await remote("GET",P);
// the socket re-points, drops a key, re-points a built-in provider and removes, freely
out.socketRepoint=await socket("POST",P,{id:"gateway",base_url:"http://127.0.0.1:9/c"});
out.socketClear=await socket("POST",P,{id:"gateway",clear_api_key:true});
out.socketBuiltin=await socket("POST",P,{id:"anthropic",base_url:"http://127.0.0.1:9/z"});
out.socketRemove=await socket("DELETE",P+"/gateway");
out.socketRemoveEnv=await socket("DELETE",P+"/envkey");
out.socketList=await socket("GET",P);
out.storedAfter=stored();
console.log(JSON.stringify(out));
await daemon.stop();
`;

test("the port refuses to register or remove a Pi provider and still lists them; the socket changes them freely", () => {
	const home = mkdtempSync(join(tmpdir(), "fc-pi-routes-"));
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
		const text = run.stdout.toString().trim().split("\n").pop() ?? "";
		expect(text).not.toContain("-secret");
		const out = JSON.parse(text);
		expect(out.create).toMatchObject({ status: 200 });
		expect(out.createEnv).toMatchObject({ status: 200 });
		for (const refused of [
			out.windowCreate,
			out.windowRepoint,
			out.windowRepointNewKey,
			out.windowClear,
			out.windowRemove,
		])
			expect(refused).toMatchObject({ status: 403, code: "socket_only" });
		for (const refused of [out.remoteCreate, out.remoteRemove])
			expect(refused).toMatchObject({
				status: 403,
				code: "remote_route_forbidden",
			});
		expect(out.unchanged).toBe(true);
		expect(out.windowList.status).toBe(200);
		expect(
			out.windowList.providers.find((p: { id: string }) => p.id === "gateway")
				.base_url,
		).toBe("http://127.0.0.1:9/a");
		expect(out.remoteList).toMatchObject({
			status: 403,
			code: "remote_route_forbidden",
		});
		const url = (answer: { providers: { id: string; base_url?: string }[] }) =>
			answer.providers.find((p) => p.id === "gateway")?.base_url;
		expect(out.socketRepoint.status).toBe(200);
		expect(url(out.socketRepoint)).toBe("http://127.0.0.1:9/c");
		expect(out.socketClear.status).toBe(200);
		expect(
			out.socketClear.providers.find((p: { id: string }) => p.id === "gateway")
				.configured,
		).toBe(false);
		expect(out.socketBuiltin.status).toBe(200);
		expect(out.socketRemove.status).toBe(200);
		expect(url(out.socketRemove)).toBeUndefined();
		expect(out.socketRemoveEnv.status).toBe(200);
		expect(
			out.socketList.providers.map((p: { id: string }) => p.id),
		).not.toContain("envkey");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}, 60000);
