import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadAnalysis } from "./analysis.ts";
import type { BuiltRemake, RemakeSettings, RemakeSummary } from "./context.ts";
import { type ManifestRef, readPins, verifyPin, verifyRef } from "./refs.ts";
import { buildStub } from "./stub.ts";

// The remake step of the Proof. With REMAKE_STUB=1 the harness builds a stub draft (stub.ts). Otherwise it runs the
// remake command, whose contract is scripts/remake-proof/README.md ("The remake command contract"):
//   ./fishcut reference remake <reference-id> --project <source> --bundle <분석 묶음> --draft-out <folder> --json
// (the harness makes the source project and runs `reference add <media>` into it first)
// A failing command is reported; this step never fakes a draft.

export const REMAKE_COMMAND = ["reference", "remake"] as const;

export async function buildRemake(
	s: RemakeSettings,
	ref: ManifestRef,
	wanted = "run",
): Promise<BuiltRemake | { problem: string }> {
	const media = verifyRef(ref, s.refsDir);
	if (!media.ok) return { problem: media.problem };
	const analysis = loadAnalysis(ref.id, s.refsDir);
	if ("problem" in analysis) return { problem: analysis.problem };
	// every build gets its own folder: the calibration's builds and the AC pass share one run folder, and a second
	// `fishcut create` into the first's source project fails with project_exists
	let tag = wanted;
	for (let n = 2; existsSync(join(s.runDir, ref.id, tag)); n++)
		tag = `${wanted}-${n}`;
	const dir = join(s.runDir, ref.id, tag);
	mkdirSync(dir, { recursive: true });
	const name = `fishcut-test-remake-${ref.id.toLowerCase()}-${tag}`;
	if (s.stub) {
		const bgmStem = analysis.bundle
			? join(analysis.bundle, "stems", "music.wav")
			: "";
		if (!bgmStem || !existsSync(bgmStem))
			return {
				problem: `${ref.id} stub needs the rea-video bundle's stems/music.wav (FISHCUT_REMAKE_BUNDLE_${ref.id})`,
			};
		try {
			const built = await buildStub({
				root: s.root,
				dir,
				name,
				reference: ref.id,
				media: media.path,
				record: analysis.record,
				bgmStem,
				run: s.run,
				env: s.env,
			});
			return {
				ref,
				media: media.path,
				analysis,
				draft: built.draft,
				summary: built.summary,
				dir,
			};
		} catch (e) {
			return {
				problem: `${ref.id} stub build failed: ${e instanceof Error ? e.message : String(e)}`,
			};
		}
	}
	const out = join(dir, name);
	// the command takes a reference id of a project: make a source project in the run folder, add the verified media
	// as its reference, and hand the command the same 분석 묶음 the checks score against (--bundle)
	const source = join(dir, "source-project");
	const fc = join(s.root, "fishcut");
	const created = await s.run([fc, "create", source, "--json"], {
		cwd: s.root,
		env: s.env,
		timeoutMs: 120_000,
	});
	if (created.code !== 0)
		return {
			problem: `${ref.id} could not create the source project: ${(created.stderr || created.stdout).replace(/\s+/g, " ").slice(0, 200)}`,
		};
	const added = await s.run(
		[fc, "reference", "add", media.path, "--project", source, "--json"],
		{ cwd: s.root, env: s.env, timeoutMs: 600_000 },
	);
	let referenceId: string | undefined;
	try {
		const a = JSON.parse(added.stdout.slice(added.stdout.indexOf("{"))) as {
			reference_id?: string;
		};
		referenceId = a.reference_id;
	} catch {
		// no JSON: reported below
	}
	if (added.code !== 0 || !referenceId)
		return {
			problem: `${ref.id} reference add gave no reference id: ${(added.stderr || added.stdout).replace(/\s+/g, " ").slice(0, 200)}`,
		};
	// the pinned original song goes in as bytes, so every run places the same audio (#1469); with no pin the search runs
	const pin = readPins(s.root)[ref.id];
	let pinned: string[] = [];
	if (pin) {
		const v = verifyPin(pin, s.refsDir);
		if (!v.ok) return { problem: `${ref.id} ${v.problem}` };
		pinned = ["--audio-file", v.path, "--audio-sha256", pin.sha256];
	}
	const r = await s.run(
		[
			fc,
			...REMAKE_COMMAND,
			referenceId,
			"--project",
			source,
			...(analysis.bundle ? ["--bundle", analysis.bundle] : []),
			...pinned,
			"--draft-out",
			out,
			"--json",
		],
		{ cwd: s.root, env: s.env, timeoutMs: 60 * 60_000 },
	);
	if (r.code !== 0)
		return {
			problem: `${ref.id} remake command not available or failed (row 6 builds it; REMAKE_STUB=1 builds a stub draft instead): ${(r.stderr || r.stdout).replace(/\s+/g, " ").slice(0, 240)}`,
		};
	const summaryFile = join(dir, "remake-summary.json");
	const printed = (() => {
		try {
			return JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as {
				draft?: string;
				summary?: RemakeSummary;
			};
		} catch {
			return {};
		}
	})();
	const summary =
		printed.summary ??
		(existsSync(summaryFile)
			? (JSON.parse(readFileSync(summaryFile, "utf8")) as RemakeSummary)
			: undefined);
	const draft = printed.draft ?? out;
	if (!summary || !existsSync(draft))
		return {
			problem: `${ref.id} remake command printed no summary or draft folder (${draft})`,
		};
	return { ref, media: media.path, analysis, draft, summary, dir };
}
