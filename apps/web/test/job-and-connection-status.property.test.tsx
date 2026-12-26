import { expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	type JobRecord,
	type PublishConnection,
	runJob,
} from "../src/shared/api/daemon.ts";
import { ERROR_SENTENCES } from "../src/shared/lib/error-sentences.ts";
import { ConnectionStatus } from "../src/widgets/publish/ui/ConnectChannel.tsx";

// #588, 7bd903ab6. A failed background job in a successful HTTP response is still a job failure.
test("adding progress polls changes only the progress history and preserves the reported job outcome", async () => {
	for (const terminal of ["done", "failed", "canceled"] as const) {
		for (const repeats of [0, 1, 3]) {
			const phases: JobRecord["status"][] = [
				"queued",
				...Array<JobRecord["status"]>(repeats).fill("running"),
				terminal,
			];
			const responder = spyOn(globalThis, "fetch").mockRejectedValue(
				new Error("unexpected extra job read"),
			);
			for (const [index, state] of phases.entries()) {
				const job: JobRecord = {
					id: "fixture",
					type: "composition.render",
					project_id: "movie",
					status: state,
					progress: (index + 1) / phases.length,
					message: null,
					result: state === "done" ? { frames: 24 } : null,
					error:
						state === "failed"
							? "render_failed: 그림을 그리지 못했습니다."
							: state === "canceled"
								? "cancelled"
								: null,
				};
				responder.mockResolvedValueOnce(Response.json({ ok: true, job }));
			}
			try {
				const seen: JobRecord["status"][] = [];
				const result = runJob("movie", "composition.render", {}, (job) =>
					seen.push(job.status),
				);
				if (terminal === "done")
					expect((await result).result).toEqual({ frames: 24 });
				else
					await expect(result).rejects.toMatchObject({
						code: `job_${terminal}`,
						message:
							terminal === "failed"
								? "작업 실패: 그림을 그리지 못했습니다."
								: "작업 취소됨",
					});
				expect(seen).toEqual(phases);
				expect(responder.mock.calls.map(([path]) => String(path))).toEqual([
					"/api/projects/movie/jobs",
					...phases.slice(1).map(() => "/api/jobs/fixture?wait=1"),
				]);
			} finally {
				responder.mockRestore();
			}
		}
	}
});

// #1743, c67593a70. Connection errors have the same Korean user sentence on each platform, regardless of service detail.
test("the connection panel presents the registered sentence for a failed connection", () => {
	for (const platform of ["instagram", "tiktok", "youtube"]) {
		for (const code of [
			"publishing_failed",
			"not_connected",
			"internal",
		] as const) {
			for (const message of [
				"Connection closed",
				"Sample response unavailable",
			]) {
				const connection: PublishConnection = {
					id: "fixture",
					platform,
					status: "failed",
					error: { code, message },
				};
				const html = renderToStaticMarkup(
					<ConnectionStatus
						flow={{
							connection,
							pasted: "",
							setPasted: () => {},
							error: null,
							start: async () => {},
							complete: async () => {},
						}}
					/>,
				);
				expect(html).toContain('data-testid="publish-connect-error"');
				expect(html).toContain(ERROR_SENTENCES[code]);
				expect(html).not.toContain(message);
				expect(html).not.toContain(code);
				expect(html).not.toContain('data-testid="publish-connect-done"');
			}
		}
	}
});
