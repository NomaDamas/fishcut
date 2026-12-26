// When the AI 작업실 asks the daemon before it is drawn (#2155): on the remote address, and not on a paired Wi-Fi phone,
// whose page also has a non-loopback address but whose own port answers by the phone's AI switch.
import { describe, expect, test } from "bun:test";
import { remoteAiGated } from "../src/widgets/ai-dock/model/use-remote-ai-access.ts";

describe("remoteAiGated", () => {
	test("the remote address asks, every other page does not", () => {
		expect(remoteAiGated({ remote: true })).toBe(true);
		expect(remoteAiGated({ remote: true, workspacePhone: false })).toBe(true);
		expect(remoteAiGated({})).toBe(false);
		expect(remoteAiGated({ remote: false })).toBe(false);
	});

	test("a paired phone on a LAN address is never gated by the tailnet check", () => {
		expect(remoteAiGated({ remote: true, workspacePhone: true })).toBe(false);
		expect(remoteAiGated({ remote: false, workspacePhone: true })).toBe(false);
	});
});
