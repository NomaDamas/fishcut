// `reference template-skill <reference-id>` (glossary 레퍼런스 템플릿, #2540): the 분석 기록 of one reference and the
// 판단 칸 become a template skill folder at a new path (packages/core/templates/reference-template.ts), which
// `--install` puts in the data folder by the same route as `skills install`. Reads the project; changes no document.
import { basename } from "node:path";
import { referenceAssets, type VideoDocument } from "@fishcut/core/document";
import {
	type AnalysisRecord,
	replaceControlChars as printable,
} from "@fishcut/core/providers";
import {
	buildReferenceTemplate,
	fullAnalysisArgs,
	REFERENCE_TEMPLATE_BASES,
	ReferenceTemplateError,
	referenceSource,
} from "@fishcut/core/templates/reference-template";
import {
	FolderExistsError,
	writeNewFolder,
} from "@fishcut/core/templates/template-folder";
import { cliCommand, type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";
import { runSkillInstall } from "./skill-install.ts";

export interface TemplateSkillOptions {
	readonly frame?: string;
	/** The new skill folder, absolute; its name is the skill's name. */
	readonly out?: string;
	/** `--params`: the 판단 칸 as parsed JSON. */
	readonly judgement?: unknown;
	readonly install?: boolean;
	/** `--project` when it was given, so the commands told back act on the same project. */
	readonly project?: string;
}

const USE =
	"reference template-skill <reference-id> --frame <base frame> --out <new folder> --params <judgement JSON|-> [--install]";

const usage = (message: string) =>
	failure("usage", message, { next: ["--help"] });

/**
 * The commands that would fill in what the reference's analysis has not read, in order. Told to the caller only, never
 * written into the skill.
 */
function nextSteps(
	id: string,
	unread: ReturnType<typeof buildReferenceTemplate>["unread"],
	project: string | undefined,
): string[] {
	const step = (args: string[]) =>
		cliCommand([
			...(project === undefined ? [] : ["--project", project]),
			...args,
		]).next_command;
	return [
		...(unread.speech || unread.sound ? [step(fullAnalysisArgs(id))] : []),
		...(unread.cuts > 0
			? [
					step(["reference", "review-prepare", id, "--wait"]),
					// rea-video knows `agent` as an AI reviewer's name; a person puts their own
					step([
						"reference",
						"review-apply",
						id,
						"--params",
						JSON.stringify({ reviewer: "agent" }),
						"--wait",
					]),
				]
			: []),
	];
}

export async function runTemplateSkill(
	id: string | undefined,
	o: TemplateSkillOptions,
	client: DaemonClient,
	base: string,
): Promise<Output> {
	if (!id) throw usage(`${USE}: give the reference id (reference list)`);
	if (!o.frame)
		throw usage(
			`${USE}: --frame is one of ${REFERENCE_TEMPLATE_BASES.join(", ")}`,
		);
	if (!o.out) throw usage(`${USE}: --out names the new skill folder`);
	if (o.judgement === undefined)
		throw usage(`${USE}: --params holds the judgement fields`);
	const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
	const asset = referenceAssets(doc).find((a) => a.id === id);
	if (!asset)
		throw failure("not_found", `reference "${id}" does not exist`, {
			next: ["reference", "list"],
		});
	const got = await client.requestOk(
		"GET",
		`${base}/references/${encodeURIComponent(id)}/analysis-record`,
	);
	const name = basename(o.out);
	let made: ReturnType<typeof buildReferenceTemplate>;
	try {
		made = buildReferenceTemplate({
			record: got.record as unknown as AnalysisRecord,
			base: o.frame,
			name,
			judgement: o.judgement,
			source: referenceSource(asset),
		});
	} catch (error) {
		if (!(error instanceof ReferenceTemplateError)) throw error;
		throw failure(
			"template_refused",
			error.field === "name"
				? `${error.message} (the skill's name is the name of the --out folder)`
				: error.message,
			{ next: ["--help"], details: { field: error.field } },
		);
	}
	try {
		writeNewFolder(o.out, made.files);
	} catch (error) {
		if (!(error instanceof FolderExistsError)) throw error;
		throw failure("conflict", error.message, { next: ["--help"] });
	}
	const installed = o.install
		? await runSkillInstall(o.out, (input) => input, client)
		: undefined;
	const files = Object.keys(made.files);
	const next = nextSteps(id, made.unread, o.project);
	return {
		value: {
			ok: true,
			name,
			folder: o.out,
			files,
			not_carried: made.not_carried,
			...(installed ? { installed: true } : {}),
			...(next.length ? { next } : {}),
		},
		human: [
			`wrote ${printable(o.out)} (${files.length} files) from reference ${printable(id)}`,
			installed
				? `installed ${name}; start a video with: create --frame ${name} --style ${name}`
				: `install it with: skills install ${printable(o.out)}`,
			...(made.not_carried.length
				? [
						"not carried over from the reference:",
						...made.not_carried.map((m) => `  ${m.what}: ${m.reason}`),
					]
				: []),
			...(next.length
				? [
						`to fill more in, run these${made.unread.cuts > 0 ? " (write the answers into review_answers.json of the 분석 묶음 before review-apply)" : ""}, then make the template again in a new folder:`,
						...next.map((command) => `  ${command}`),
					]
				: []),
		].join("\n"),
	};
}
