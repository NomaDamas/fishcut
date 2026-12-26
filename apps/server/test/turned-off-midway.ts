// A device the Mac turns off after the door has let its request in, while the body is still arriving.
import { spyOn } from "bun:test";
import type { Daemon } from "../src/daemon.ts";

/** What the daemon answers `send` when `device` is turned off before the body it is handed, `sent` as JSON, is whole. */
export async function turnedOffMidway(
	{ tailnetDevices: devices }: Daemon,
	device: string,
	sent: unknown,
	send: (body: ReadableStream<Uint8Array>) => Promise<Response>,
): Promise<Response> {
	const signal = devices.signal.bind(devices);
	const inside = Promise.withResolvers<void>();
	// the signal is what the door hands a device it lets in
	const door = spyOn(devices, "signal").mockImplementation((id) => {
		inside.resolve();
		return signal(id);
	});
	const off = Promise.withResolvers<void>();
	const [whole, text] = [JSON.stringify(sent), new TextEncoder()];
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(text.encode(whole.slice(0, 1)));
			await off.promise;
			controller.enqueue(text.encode(whole.slice(1)));
			controller.close();
		},
	});
	try {
		const answer = send(body);
		await inside.promise;
		devices.setAi(device, false);
		off.resolve();
		return await answer;
	} finally {
		door.mockRestore();
		devices.setAi(device, true);
	}
}
