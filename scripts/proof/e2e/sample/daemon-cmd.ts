// How the sample daemon is started (same placeholders as FISHCUT_DAEMON_CMD: {socket} {port} {data}).
export const SAMPLE_DAEMON_CMD =
	"bun scripts/proof/e2e/sample/daemon.ts --socket {socket} --port {port} --data-dir {data}";
