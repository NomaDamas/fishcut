// What a video's page says when the daemon does not let it in: the answer to its read has the reason (the Mac disconnected
// this phone), and the event stream, which is refused too and tries again every few seconds, does not write over it.
import { afterEach, expect, test } from "bun:test";
import { ProjectMirror } from "../src/entities/project/model/project-mirror.ts";

const REASON =
	"이 휴대폰의 연결이 만료되었거나 해제되었습니다. 컴퓨터에서 QR을 다시 여세요.";
const LOST = "데몬과의 연결이 끊겼습니다. 데몬을 확인한 뒤 다시 시도하세요.";
const real = { EventSource: globalThis.EventSource, fetch: globalThis.fetch };
afterEach(() => Object.assign(globalThis, real));

/** A daemon that refuses every request; `fail` is one more failed try of the stream. */
function refusing(
	status = 401,
	error = { code: "phone_access_required", message: REASON },
) {
	const streams: { onerror: (() => void) | null }[] = [];
	globalThis.EventSource = class {
		static readonly CLOSED = 2;
		// the browser goes on trying by itself, so that the test alone says when a try fails
		readyState = 0;
		onerror: (() => void) | null = null;
		constructor() {
			streams.push(this);
		}
		addEventListener() {}
		close() {}
	} as unknown as typeof EventSource;
	globalThis.fetch = (async () =>
		Response.json({ ok: false, error }, { status })) as unknown as typeof fetch;
	return { fail: () => streams.at(-1)?.onerror?.() };
}

test("the reason stays, whichever of the two answers comes last", async () => {
	for (const streamFirst of [true, false]) {
		const { fail } = refusing();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		if (streamFirst) fail();
		await mirror.refresh();
		expect(mirror.store.get().error).toBe(REASON);
		fail();
		fail();
		expect(mirror.store.get()).toMatchObject({
			status: "error",
			live: false,
			error: REASON,
		});
		mirror.stop();
	}
});

test("a page that has its document says that the connection is gone", () => {
	const { fail } = refusing();
	const mirror = new ProjectMirror("p1");
	mirror.start();
	mirror.store.set((v) => ({ ...v, status: "ready", live: true }));
	fail();
	expect(mirror.store.get()).toMatchObject({ live: false, error: LOST });
	mirror.stop();
});

test("a project that is not open is no lost connection: the page can say how it comes back", async () => {
	const { fail } = refusing(404, {
		code: "project_not_open",
		message: "project p1 is not open",
	});
	const mirror = new ProjectMirror("p1");
	mirror.start();
	await mirror.refresh();
	fail();
	expect(mirror.store.get()).toMatchObject({
		status: "error",
		closed: true,
		error: "이 프로젝트는 열려 있지 않습니다.",
	});
	mirror.stop();

	refusing();
	const refused = new ProjectMirror("p1");
	await refused.refresh();
	expect(refused.store.get().closed).toBe(false);
	refused.stop();
});
