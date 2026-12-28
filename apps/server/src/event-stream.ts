import type { Project, ProjectEvent } from "./project.ts";
import type { RouteContext } from "./route-context.ts";

export interface WindowEventFeed {
	hello: ProjectEvent;
	subscribe(send: (data: ProjectEvent) => void): () => void;
}

/**
 * Server-sent events for one project: `hello` with the current revision, then every project event. `phone`: the page is
 * a phone's, which a daemon restart does not cut short (`DaemonActivity.phones`).
 */
export function eventStream(
	project: Project,
	req: Request,
	phone = false,
): Response {
	const feed = projectEventFeed(project, phone);
	return sseResponse(req, feed.hello, feed.subscribe);
}

export function projectEventFeed(
	project: Project,
	phone = false,
): WindowEventFeed {
	return {
		hello: {
			event: "hello",
			data: {
				id: project.id,
				revision: project.revision,
				base_revision: project.baseRevision,
			},
		},
		subscribe: (send) => project.subscribe(send, phone),
	};
}

export function presenceEventFeed(
	ctx: Pick<RouteContext, "build" | "presence">,
	phone = false,
): WindowEventFeed {
	return {
		hello: { event: "hello", data: ctx.build() },
		subscribe: (send) => ctx.presence(send, phone),
	};
}

/** An event stream with a hello event, subscribed events and a keepalive comment every 15 s. */
export function sseResponse(
	req: Request,
	hello: ProjectEvent,
	subscribe: (send: (e: ProjectEvent) => void) => () => void,
): Response {
	const encoder = new TextEncoder();
	let unsubscribe = () => {};
	let heartbeat: ReturnType<typeof setInterval> | undefined;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (e: ProjectEvent) => {
				try {
					controller.enqueue(
						encoder.encode(
							`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`,
						),
					);
				} catch {
					unsubscribe();
				}
			};
			send(hello);
			const off = subscribe(send);
			let done = false;
			unsubscribe = () => {
				if (done) return;
				done = true;
				off();
			};
			heartbeat = setInterval(() => {
				try {
					controller.enqueue(encoder.encode(": keepalive\n\n"));
				} catch {
					unsubscribe();
					clearInterval(heartbeat);
				}
			}, 15_000);
			req.signal.addEventListener("abort", () => {
				unsubscribe();
				clearInterval(heartbeat);
				try {
					controller.close();
				} catch {}
			});
		},
		cancel() {
			unsubscribe();
			clearInterval(heartbeat);
		},
	});
	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream",
			"cache-control": "no-store",
			connection: "keep-alive",
		},
	});
}
