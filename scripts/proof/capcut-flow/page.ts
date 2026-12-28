// The comparison page: one local HTML page from the verdict file (per step: CapCut capture | Fishcut capture |
// verdict | reason, doc or fix). The page and the captures stay in the git-ignored research folder.
//   bun scripts/proof/capcut-flow/page.ts [--verdicts <file>] [--out <file.html>] [--stages import,cut,...] [--title T]
// Default: the verdict file of AC-14 (verdicts.ts) and `comparison.html` next to it. The page links the captures by
// paths relative to itself, so it opens from disk. It also shows the checker's problems, so an unfinished file
// still renders. Prints the page path; exit 0, 2 when the verdict file is missing or not JSON.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	checkVerdicts,
	DEFAULT_VERDICTS,
	parseStages,
	REPO_ROOT,
	repoEnv,
	resolveRef,
	STAGE_LABELS,
	STAGES,
	type Step,
	type VerdictFile,
	type VerdictReport,
} from "./verdicts.ts";

const esc = (s: unknown) =>
	String(s ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");

const VERDICT_LABEL: Record<string, string> = {
	same: "같음",
	fixed: "고침",
	exception: "예외",
	open: "미정",
};

function imageCell(
	ref: string | undefined,
	base: string,
	pageDir: string,
): string {
	if (!ref) return `<td class="shot missing">캡처 없음</td>`;
	const abs = resolveRef(base, ref);
	if (!existsSync(abs))
		return `<td class="shot missing">없는 파일<br><code>${esc(ref)}</code></td>`;
	const href = relative(pageDir, abs).split("\\").join("/");
	return `<td class="shot"><a href="${esc(href)}" target="_blank" rel="noopener"><img src="${esc(href)}" alt="${esc(ref)}" loading="lazy"></a></td>`;
}

function evidence(step: Step): string {
	const parts: string[] = [];
	if (step.verdict === "fixed") {
		parts.push(`<div><b>고친 곳</b> <code>${esc(step.fixed_by)}</code></div>`);
		parts.push(`<div><b>기능</b> <code>${esc(step.feature)}</code></div>`);
	}
	if (step.verdict === "exception") {
		parts.push(`<div><b>이유</b> ${esc(step.reason)}</div>`);
		parts.push(
			`<div><b>문서</b> <code>${esc(step.doc)}</code>${step.doc_anchor ? ` "${esc(step.doc_anchor)}"` : ""}</div>`,
		);
	}
	if (step.note) parts.push(`<div class="note">${esc(step.note)}</div>`);
	return parts.join("");
}

export function renderPage(
	file: VerdictFile,
	report: VerdictReport,
	base: string,
	pageDir: string,
	title = "흐름 비교",
): string {
	const steps = Array.isArray(file.steps) ? [...file.steps] : [];
	const order = (s: Step) => {
		const i = (STAGES as readonly string[]).indexOf(s.stage);
		return i < 0 ? STAGES.length : i;
	};
	steps.sort((a, b) => order(a) - order(b));
	const rows = steps
		.map(
			(s) => `<tr id="${esc(s.step)}">
<td class="what"><div class="id">${esc(s.step)}</div><div class="stage">${esc((STAGE_LABELS as Record<string, string>)[s.stage] ?? s.stage)}</div><div>${esc(s.action)}</div></td>
${imageCell(s.capcut_ref, base, pageDir)}
${imageCell(s.fishcut_ref, base, pageDir)}
<td class="verdict"><span class="badge ${esc(s.verdict)}">${esc(VERDICT_LABEL[s.verdict] ?? s.verdict)}</span></td>
<td class="why">${evidence(s)}</td>
</tr>`,
		)
		.join("\n");
	const problems = report.problems.length
		? `<section class="problems"><h2>검사 문제 ${report.problems.length}개</h2><ul>${report.problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></section>`
		: `<p class="ok">검사 통과: ${esc(report.summary)}</p>`;
	return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root { --bg: #fafaf9; --fg: #1c1917; --muted: #78716c; --line: #e7e5e4; --card: #ffffff;
  --same: #15803d; --fixed: #1d4ed8; --exception: #b45309; --open: #b91c1c; }
@media (prefers-color-scheme: dark) { :root { --bg: #1c1917; --fg: #f5f5f4; --muted: #a8a29e; --line: #44403c;
  --card: #292524; --same: #4ade80; --fixed: #93c5fd; --exception: #fbbf24; --open: #f87171; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px 16px; background: var(--bg); color: var(--fg);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif; }
h1 { font-size: 20px; margin: 0 0 4px; }
.meta { color: var(--muted); margin: 0 0 16px; }
.counts span { margin-right: 12px; }
.problems { border: 1px solid var(--open); border-radius: 8px; padding: 8px 16px; margin: 16px 0; }
.problems h2 { font-size: 15px; color: var(--open); margin: 4px 0; }
.ok { color: var(--same); }
.wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; min-width: 900px; background: var(--card); }
th, td { border-bottom: 1px solid var(--line); padding: 10px; vertical-align: top; text-align: left; }
th { font-size: 12px; color: var(--muted); font-weight: 600; }
td.what { width: 18%; } td.shot { width: 30%; } td.verdict { width: 7%; } td.why { width: 15%; }
td.shot img { width: 100%; height: auto; border: 1px solid var(--line); border-radius: 4px; display: block; background: #1c1917; }
td.missing { color: var(--open); }
.id { font-family: ui-monospace, monospace; font-size: 12px; color: var(--muted); }
.stage { font-weight: 600; }
.badge { display: inline-block; padding: 2px 8px; border-radius: 999px; border: 1px solid currentColor; font-weight: 600; }
.badge.same { color: var(--same); } .badge.fixed { color: var(--fixed); }
.badge.exception { color: var(--exception); } .badge.open { color: var(--open); }
.why div { margin-bottom: 4px; } .note { color: var(--muted); }
code { font-family: ui-monospace, monospace; font-size: 12px; word-break: break-all; }
</style>
</head>
<body>
<h1>${esc(title)}</h1>
<p class="meta">기준 ${esc(file.as_of ?? "(as_of 없음)")}, 단계 ${steps.length}개.
<span class="counts">${(["same", "fixed", "exception", "open"] as const).map((v) => `<span>${VERDICT_LABEL[v]} ${report.counts[v]}</span>`).join("")}</span></p>
${problems}
<div class="wrap"><table>
<thead><tr><th>단계</th><th>CapCut 캡처</th><th>Fishcut 캡처</th><th>판정</th><th>근거</th></tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
</body>
</html>
`;
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			verdicts: { type: "string" },
			out: { type: "string" },
			title: { type: "string" },
			stages: { type: "string" },
		},
	});
	const file = resolve(
		REPO_ROOT,
		values.verdicts || process.env.FISHCUT_AC14_VERDICTS || DEFAULT_VERDICTS,
	);
	if (!existsSync(file)) {
		console.error(`verdict file ${file} does not exist`);
		process.exit(2);
	}
	let data: VerdictFile;
	try {
		data = JSON.parse(readFileSync(file, "utf8")) as VerdictFile;
	} catch (e) {
		console.error(
			`verdict file ${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`,
		);
		process.exit(2);
	}
	const out = resolve(values.out ?? join(dirname(file), "comparison.html"));
	mkdirSync(dirname(out), { recursive: true });
	const report = checkVerdicts(
		data,
		repoEnv(
			file,
			parseStages(values.stages ?? process.env.FISHCUT_AC14_STAGES),
		),
	);
	writeFileSync(
		out,
		renderPage(data, report, dirname(file), dirname(out), values.title),
	);
	console.log(out);
}
