// The one way to a reference's 분석 묶음 (#2539): every job and reader that opens the folder refuses one that leads
// outside the project, before it reads or starts anything. An analysis is the way out, so it does not refuse.
import { afterAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createDocument } from "@fishcut/core/document";
import { createDefaultProviders } from "@fishcut/core/providers";
import { bundleLock } from "../src/analysis-bundle.ts";
import { bgmJob } from "../src/bgm-jobs.ts";
import type { ApiError } from "../src/errors.ts";
import type { JobType } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";
import {
	referenceAnalyzeJob,
	referenceMomentsJob,
	referenceReviewJob,
	referenceSurveyJob,
	referenceTilesJob,
} from "../src/reference-jobs.ts";
import { referencePrevizJob } from "../src/reference-previz-jobs.ts";
import { referencePrevizWorker } from "../src/reference-previz-work.ts";
import { referenceSfxJob } from "../src/reference-sfx-jobs.ts";
import { referenceSfxWorker } from "../src/reference-sfx-work.ts";
import type { WorkerContext } from "../src/worker.ts";

const FIXTURE = join(
	import.meta.dir,
	"../../../packages/core/providers/reference/fixtures/rea-breakdown.synthetic.json",
);
const root = realpathSync(mkdtempSync(join(tmpdir(), "fishcutbundles.")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let made = 0;
function setup() {
	const dir = join(root, `${made++}`);
	const bundle = join(dir, "analysis", "references", "ref", "rea-video");
	const put = (path: string, text: string) => {
		mkdirSync(dirname(join(bundle, path)), { recursive: true });
		writeFileSync(join(bundle, path), text);
	};
	put("stems/effects.wav", "sound");
	put("fishcut-run.json", '{"source_sha256":"now"}');
	put("review_answers.json", '{"shots":[]}');
	copyFileSync(FIXTURE, join(bundle, "breakdown.json"));
	writeFileSync(join(dir, "ref.mp4"), "video");
	const project = {
		dir,
		doc: {
			...createDocument({ name: "fixture" }),
			assets: [
				{
					id: "ref",
					kind: "reference",
					props: { duration_us: 3_000_000 },
					source: { root: "project", path: "ref.mp4", sha256: "now" },
				},
			],
		},
	} as unknown as Project;
	return { dir, bundle, put, project };
}

const providers = createDefaultProviders();
const range = { start_us: 0, end_us: 1_000_000 };
const OPENERS: [JobType, object][] = [
	[referenceSurveyJob, {}],
	[referenceMomentsJob, {}],
	[referenceTilesJob, range],
	[referenceReviewJob("prepare"), {}],
	[referenceReviewJob("apply"), { reviewer: "agent" }],
	[referenceSfxJob(), {}],
	[referencePrevizJob(providers), { shots: ["1"] }],
	[bgmJob(providers), { recognize: false }],
];
function refused(project: Project, [job, params]: (typeof OPENERS)[number]) {
	try {
		job.prepare(project, { reference_id: "ref", ...params }, { local: true });
		return "accepted";
	} catch (error) {
		return (error as ApiError).body;
	}
}

describe("a 분석 묶음 that leads outside the project", () => {
	const outside = join(root, "outside.wav");
	writeFileSync(outside, "outside");
	const faults: [string, (s: ReturnType<typeof setup>) => void][] = [
		[
			"stems/effects.wav is a symbolic link",
			({ bundle }) => {
				rmSync(join(bundle, "stems/effects.wav"));
				symlinkSync(outside, join(bundle, "stems/effects.wav"));
			},
		],
		[
			"moments/look/find.task.json has an id that is not a plain name",
			({ put }) => put("moments/look/find.task.json", '{"id":"../../../x"}'),
		],
		[
			"survey/survey.json is not JSON that can be checked",
			({ put }) =>
				put("survey/survey.json", '{"rounds":[["overview"]],"t":NaN}'),
		],
		[
			"survey/survey.j\u017fon is not a name rea-video writes",
			({ put }) =>
				put("survey/survey.j\u017fon", '{"rounds":[["../../../x"]]}'),
		],
		[
			"BREAKDOWN.json is not a name rea-video writes",
			({ bundle }) =>
				renameSync(
					join(bundle, "breakdown.json"),
					join(bundle, "BREAKDOWN.json"),
				),
		],
	];

	test("every job that opens the folder accepts an ordinary one", () => {
		const { project } = setup();
		for (const opener of OPENERS)
			expect(refused(project, opener), opener[0].type).toBe("accepted");
	});

	test.each(faults)(
		"is refused by every job that opens it: %s",
		(why, harm) => {
			const s = setup();
			harm(s);
			for (const opener of OPENERS)
				expect(refused(s.project, opener), opener[0].type).toMatchObject({
					code: "bad_params",
					message: `the 분석 묶음 cannot be used: ${why}; run reference.analyze again`,
				});
			const analyze = referenceAnalyzeJob(providers);
			expect(
				refused(s.project, [analyze, { model: "rea-video-analysis" }]),
			).toBe("accepted");
		},
	);

	test.each(faults)(
		"is refused by the workers that read it: %s",
		async (why, harm) => {
			const s = setup();
			harm(s);
			const params = {
				bundle_dir: s.bundle,
				stem: join(s.bundle, "stems/effects.wav"),
				project_dir: s.dir,
				out: "analysis/out",
				shots: ["1"],
				video: join(s.dir, "ref.mp4"),
				model: "cozyclay-previz",
			};
			for (const worker of [referenceSfxWorker, referencePrevizWorker])
				await expect(
					(async () => worker.run(params, {} as WorkerContext))(),
					worker.type,
				).rejects.toThrow(`bad_params: the 분석 묶음 cannot be used: ${why}`);
		},
	);

	test("a level of the folder in another spelling is refused by everything, an analysis too", () => {
		const analyze: (typeof OPENERS)[number] = [
			referenceAnalyzeJob(providers),
			{ model: "rea-video-analysis" },
		];
		for (const [path, other] of [
			["analysis", "Analysis"],
			["analysis", "analy\u017fis"],
			["analysis/references", "analysis/REFERENCES"],
			["analysis/references/ref", "analysis/references/REF"],
			[
				"analysis/references/ref/rea-video",
				"analysis/references/ref/Rea-Video",
			],
		] as const) {
			const s = setup();
			renameSync(join(s.dir, path), join(s.dir, other));
			// On a file system that tells the two apart the folder is just not there.
			if (!existsSync(join(s.dir, path))) continue;
			for (const opener of [...OPENERS, analyze])
				expect(
					refused(s.project, opener),
					`${opener[0].type} with ${other}`,
				).toMatchObject({
					code: "bad_params",
					message: expect.stringContaining(
						`${path} is spelled another way on disk`,
					),
				});
		}
	});

	test("a folder a job is writing is busy, not broken", () => {
		const s = setup();
		s.put("breakdown.json", '{"half');
		writeFileSync(bundleLock(s.bundle), `${process.pid}\n`);
		for (const opener of OPENERS)
			expect(refused(s.project, opener), opener[0].type).toMatchObject({
				code: "analysis_busy",
				retryable: true,
			});
	});
});
