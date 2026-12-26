import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalysisProject } from "../src/entities/project/index.ts";
import { AnalysisRail } from "../src/pages/projects/ui/AnalysisRail.tsx";

test("분석한 영상 says which one is a second copy of the same video", () => {
	const analysis = (id: string, copy?: true) =>
		({
			id,
			name: `분석 ${id}`,
			opened_at: null,
			analysis: {
				url: "https://www.youtube.com/shorts/AAAAAAAAAAA",
				video_id: "youtube:AAAAAAAAAAA",
				reference_id: null,
				skill: null,
				...(copy ? { copy } : {}),
			},
		}) as unknown as AnalysisProject;
	const html = renderToStaticMarkup(
		<AnalysisRail
			current={undefined}
			analyses={[analysis("first"), analysis("second", true)]}
			videos={[]}
			error={null}
			canStart
			onOpen={() => {}}
			onOpenProject={() => {}}
			onUseTemplate={() => {}}
		/>,
	);
	const row = (id: string) =>
		new RegExp(`data-analysis="${id}".*?</a>`, "s").exec(html)?.[0] ?? "";
	expect(row("first")).toContain(">템플릿 없음<");
	expect(row("second")).toContain(">사본, 템플릿 없음<");
});
