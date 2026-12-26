// The connection cache (connection-cache.ts): `peek` answers from memory and never asks inside its own call; a missing or
// expired answer is asked for once at a time; a change while a check runs wins over the older answer.
import { expect, test } from "bun:test";
import {
	CONNECTED_RETRY_MS,
	CONNECTED_TTL_MS,
	ConnectionCache,
} from "../connection-cache.ts";

function cache(answer: (id: string) => Promise<boolean>) {
	const clock = { t: 1_000_000 };
	const asked: string[] = [];
	const c = new ConnectionCache(
		async (id) => {
			asked.push(id);
			return answer(id);
		},
		() => clock.t,
	);
	return { c, clock, asked };
}

// dc110599e: multiple status readers must not synchronously contact the keychain,
// and each channel checked during one burst is queried exactly once.
test("generated bursts of cache peeks coalesce by channel", async () => {
	for (let size = 1; size <= 6; size++) {
		const { c, asked } = cache(async (id) => id.endsWith("0"));
		const ids = Array.from({ length: size }, (_, i) => `channel-${i}`);
		for (const id of [...ids, ...ids.toReversed(), ...ids])
			expect(c.peek(id)).toBeUndefined();
		expect(asked).toEqual([]);
		await c.settled();
		expect(asked.sort()).toEqual([...ids].sort());
		for (const id of ids) expect(c.peek(id)).toBe(id.endsWith("0"));
		expect(asked).toHaveLength(size);
	}
});

test("a peek that finds nothing answers undefined, asks off its own call, and asks once however many peeks came", async () => {
	const { c, asked } = cache(async () => true);
	expect(c.peek("a")).toBeUndefined();
	expect(c.peek("a")).toBeUndefined();
	expect(asked).toEqual([]);
	await c.settled();
	expect(asked).toEqual(["a"]);
	expect(c.peek("a")).toBe(true);
	expect(asked).toEqual(["a"]);
});

test("a check that throws counts as not connected, and is asked again after the short wait only", async () => {
	let fail = true;
	const { c, clock, asked } = cache(async () => {
		if (fail) throw new Error("locked");
		return true;
	});
	c.peek("a");
	await c.settled();
	expect(c.peek("a")).toBe(false);
	await c.settled();
	expect(asked).toHaveLength(1);
	fail = false;
	clock.t += CONNECTED_RETRY_MS;
	// the old answer shows while the new one is asked for
	expect(c.peek("a")).toBe(false);
	await c.settled();
	expect(asked).toHaveLength(2);
	expect(c.peek("a")).toBe(true);
});

test("a connected answer is kept for the lifetime, then shown while a new one is asked for", async () => {
	const { c, clock, asked } = cache(async () => true);
	c.peek("a");
	await c.settled();
	clock.t += CONNECTED_TTL_MS - 1;
	expect(c.peek("a")).toBe(true);
	await c.settled();
	expect(asked).toHaveLength(1);
	clock.t += 1;
	expect(c.peek("a")).toBe(true);
	await c.settled();
	expect(asked).toHaveLength(2);
});

test("a forget or a set while a check runs wins over that check's older answer", async () => {
	let release: (v: boolean) => void = () => {};
	const { c } = cache(
		() =>
			new Promise<boolean>((resolve) => {
				release = resolve;
			}),
	);
	c.peek("a");
	await Promise.resolve();
	await Promise.resolve();
	c.set("a", false);
	release(true);
	await c.settled();
	expect(c.peek("a")).toBe(false);
	c.forget("a");
	expect(c.peek("a")).toBeUndefined();
	await Promise.resolve();
	await Promise.resolve();
	c.set("a", true);
	release(false);
	await c.settled();
	expect(c.peek("a")).toBe(true);
});

test("ensure waits for the one check when nothing is known, and answers from memory after", async () => {
	const { c, asked } = cache(async () => true);
	expect(await c.ensure("a")).toBe(true);
	expect(await c.ensure("a")).toBe(true);
	expect(asked).toEqual(["a"]);
	// two readers at once share the one check
	const both = await Promise.all([c.ensure("b"), c.ensure("b")]);
	expect(both).toEqual([true, true]);
	expect(asked).toEqual(["a", "b"]);
});

test("ensure says not connected for a check that throws", async () => {
	const { c } = cache(async () => {
		throw new Error("locked");
	});
	expect(await c.ensure("a")).toBe(false);
});
