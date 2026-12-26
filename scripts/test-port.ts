/**
 * A port nothing listens on, for a test that must know the port before anything opens it. The probe names 127.0.0.1,
 * where the daemon listens: without a host, macOS also hands out a port another program holds on 127.0.0.1 (#2835).
 * This file imports nothing: the daemons a test starts as their own process read it too, and test-preload.ts there
 * would clear the remote mode they were given.
 */
export function freePort(): number {
	const probe = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response(),
	});
	const { port } = probe;
	probe.stop(true);
	if (port === undefined) throw new Error("no free port");
	return port;
}
