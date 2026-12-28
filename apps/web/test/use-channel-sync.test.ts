// The sync of the 지표 page as a phone drives it over a network that comes and goes (#2719), and as the Mac's own window
// does. The daemon is the test's own.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { useChannelSync } from "../src/pages/metrics/ui/ChannelSync.tsx";
import {
	type ChannelSyncState,
	DaemonError,
	daemon,
} from "../src/shared/api/index.ts";
import { runHook, until } from "./run-hook.ts";

const OLD = "2026-11-24T09:00:00.000Z";
const LATER = "2026-11-24T09:00:07.000Z";
const AWAY = "Mac에 연결할 수 없습니다.";
const failure = (code: string, message: string, status = 0) =>
	new DaemonError(status, {
		code,
		message,
		retryable: true,
		next_command: null,
		next_argv: null,
	});
const lost = () => failure("daemon_unavailable", AWAY);

/** The daemon: what it says of the channel now, and what it was asked. */
let mac: ReturnType<typeof fakeMac>;
const restores: (() => void)[] = [];
afterEach(() => {
	for (const restore of restores.splice(0)) restore();
});
beforeEach(() => {
	mac = fakeMac();
});
function fakeMac() {
	const now = {
		asked: [] as string[],
		attemptedAt: OLD,
		running: [] as string[],
		/** Nothing answers. */
		away: false,
		press: async (): Promise<void> => {},
	};
	const state = (): ChannelSyncState => ({
		channels: [
			{
				channelId: "ig",
				platform: "instagram",
				name: "test_channel",
				attemptedAt: now.attemptedAt,
				syncedAt: now.attemptedAt,
				listed: 1,
				added: 0,
				errors: [],
				counts: null,
				nextAutoAt: null,
			},
		],
		running: now.running,
		timer: true,
		interval_ms: 6 * 3_600_000,
		retry_ms: 3_600_000,
	});
	const read = spyOn(daemon, "channelSyncStatus").mockImplementation(
		async () => {
			now.asked.push("state");
			if (now.away) throw lost();
			return state() as never;
		},
	);
	const press = spyOn(daemon, "syncChannels").mockImplementation(async () => {
		now.asked.push("press");
		await now.press();
		if (now.away) throw lost();
		now.attemptedAt = LATER;
		return {
			ok: true,
			results: [
				{
					channelId: "ig",
					platform: "instagram",
					name: "test_channel",
					attemptedAt: LATER,
					status: "synced",
					listed: 1,
					added: 1,
					observed: 1,
					errors: [],
				},
			],
		};
	});
	restores.push(
		() => read.mockRestore(),
		() => press.mockRestore(),
	);
	return now;
}

/** The page: how often it read its numbers again, and what the phone was told. */
async function open(afar = true) {
	let numbers = 0;
	const said: [string, boolean][] = [];
	const { now, end } = runHook(() =>
		useChannelSync(
			() => void numbers++,
			afar
				? { say: (words, failed) => void said.push([words, failed]) }
				: undefined,
		),
	);
	restores.push(end);
	await until(() => now().state !== null, "the state");
	mac.asked.length = 0;
	return { now, said, numbers: () => numbers };
}

test("a phone reads the numbers again as soon as the Mac answers, also while the Mac still reads, and at the end of that", async () => {
	const { now, numbers } = await open();
	await now().reread();
	expect(numbers()).toBe(0);
	mac.away = true;
	await now().reread();
	await until(() => now().error === AWAY, "the reason");
	expect(numbers()).toBe(0);
	mac.away = false;
	mac.running = ["ig"];
	await now().reread();
	await until(() => now().error === null, "the reason is gone");
	expect(numbers()).toBe(1);
	await now().reread();
	expect(numbers()).toBe(1);
	mac.running = [];
	await now().reread();
	expect(numbers()).toBe(2);
});

test("while nothing answers the state is asked for until something does", async () => {
	const { now, numbers } = await open();
	mac.away = true;
	await now().reread();
	await until(() => now().error === AWAY, "the reason");
	mac.away = false;
	mac.asked.length = 0;
	// by the page itself, once in two seconds
	await until(() => numbers() === 1, "the numbers");
	expect(mac.asked).toEqual(["state"]);
	await until(() => now().error === null, "the reason is gone");
	await Bun.sleep(2200);
	expect(mac.asked).toEqual(["state"]);
}, 10_000);

test("a press says what it brought in the phone's notice alone, and reads the numbers once", async () => {
	const { now, said, numbers } = await open();
	// the page asks for the state while the Mac reads
	mac.press = async () => {
		mac.running = ["ig"];
		await now().reread();
		mac.running = [];
	};
	await now().sync();
	expect(said).toEqual([["1개 채널을 읽었습니다. 새 영상 1개", false]]);
	expect(numbers()).toBe(1);
	expect(now()).toMatchObject({ notice: null, error: null });
	await until(() => now().pressed === null, "the end of the press");
});

test("a press whose answer was lost is no failure when the Mac has it", async () => {
	const { now, said, numbers } = await open();
	// it had read the channel by the time the phone could ask
	mac.press = async () => {
		mac.attemptedAt = LATER;
		throw lost();
	};
	await now().sync();
	expect(said).toEqual([]);
	expect(numbers()).toBe(1);
	// it reads on
	mac.press = async () => {
		mac.running = ["ig"];
		// Tailscale answers in the daemon's place
		throw failure("bad_response", "Bad Gateway", 502);
	};
	await now().sync();
	expect(said).toEqual([]);
	expect(numbers()).toBe(2);
	mac.running = [];
	await now().reread();
	expect(numbers()).toBe(3);
});

test("a press that did not reach the Mac says so, also when the Mac is back at once or had read by itself before", async () => {
	const { now, said } = await open();
	const lose = async () => {
		throw lost();
	};
	mac.press = lose;
	await now().sync();
	expect(said).toEqual([[AWAY, true]]);
	// the daemon's timer read the channel after the page last asked, and before the press
	mac.attemptedAt = LATER;
	await now().sync();
	expect(said).toHaveLength(2);
	// nothing answers at all, and what the page read last is that the Mac reads
	mac.running = ["ig"];
	await now().reread();
	mac.away = true;
	await now().sync();
	expect(said).toHaveLength(3);
	// the daemon's own refusal is said as it is, whatever the daemon does by itself
	mac.away = false;
	mac.press = async () => {
		throw failure("remote_forbidden", "이 기기에서는 할 수 없습니다.", 403);
	};
	await now().sync();
	expect(said.at(-1)).toEqual(["이 기기에서는 할 수 없습니다.", true]);
});

test("the Mac's own window asks once for a press, says it above the numbers, and waits for nobody", async () => {
	const { now, said, numbers } = await open(false);
	await now().sync();
	expect(mac.asked).toEqual(["press", "state"]);
	await until(() => now().notice !== null, "the line");
	expect(now().notice).toBe("1개 채널을 읽었습니다. 새 영상 1개");
	expect(said).toEqual([]);
	mac.away = true;
	await now().reread();
	await until(() => now().error === AWAY, "the reason");
	mac.away = false;
	await now().reread();
	expect(numbers()).toBe(1);
});
