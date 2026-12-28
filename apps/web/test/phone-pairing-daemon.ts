// Only the integration test selects a loopback interface for the phone listener. With FISHCUT_TEST_TAILNET the daemon also
// answers for the faked Tailscale of remote-setup.ts; `{port}` in FISHCUT_PUBLIC_URL is the port it was given.
import { DATA_DIR_ENV } from "@fishcut/core/data-folder";
import { useFfmpegEnv as configureFfmpeg } from "@fishcut/core/ffmpeg";
import { Daemon } from "../../server/src/daemon.ts";
import { watchParent } from "../../server/src/parent-watch.ts";
import { fakeTailnet } from "./remote-setup.ts";

const [dataDir, socket, port] = Bun.argv.slice(2);
if (!dataDir || !socket || !port)
	throw new Error(
		"Expected data directory, socket and port from the proof harness",
	);
process.env[DATA_DIR_ENV] = dataDir;
configureFfmpeg();
const daemon = Daemon.launch({
	dataDir,
	socket,
	port: Number(port),
	...(process.env.FISHCUT_PUBLIC_URL
		? { publicUrl: process.env.FISHCUT_PUBLIC_URL.replace("{port}", port) }
		: {}),
	...(process.env.FISHCUT_TEST_TAILNET ? { tailnet: fakeTailnet } : {}),
	channelSync: { auto: false },
	phoneNetwork: () => ({ address: "127.0.0.1", identity: "loopback-test" }),
});
const stop = () => {
	void daemon.stop().then(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
watchParent(stop);
