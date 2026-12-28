import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { reviewDocument } from "../../../packages/core/test/fixtures/review-document.ts";
import { sampleDocument } from "../../../packages/core/test/fixtures/sample-document.ts";
import { DocumentEditor } from "../src/features/edit/model/editor.ts";
import { Playback } from "../src/features/playback/model/playback.ts";
import { Selection } from "../src/features/select-segment/model/selection.ts";
import { DraftLeftoverBand } from "../src/pages/editor/ui/DraftLeftoverBand.tsx";
import { buttonClass } from "../src/shared/ui/Button.tsx";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	EyeIcon,
	EyeOffIcon,
	HomeIcon,
	LinkIcon,
	LockIcon,
	MoreIcon,
	SearchIcon,
	UnlinkIcon,
	VideosIcon,
	VolumeIcon,
	VolumeOffIcon,
	WarningIcon,
} from "../src/shared/ui/icons.tsx";
import { PathText } from "../src/shared/ui/PathText.tsx";
import { CutSuggestionsPanel } from "../src/widgets/cuts/ui/CutSuggestionsPanel.tsx";
import { BackgroundLook } from "../src/widgets/inspector/ui/PictureLook.tsx";
import { RepeatFields } from "../src/widgets/inspector/ui/RepeatFields.tsx";
import { ProjectDetails } from "../src/widgets/project-settings/ui/ProjectSettings.tsx";
import { Review } from "../src/widgets/review/ui/Review.tsx";
import { Step } from "../src/widgets/short-steps/ui/Step.tsx";

// The sidebar moved to 16px Lucide icons in 07a8ac0b9. The other controls retain the defaults from 540a1aff4.
test("each migrated icon retains its dimensions across explicit sizes and rendering modes", () => {
	const groups = [
		{ size: 16, icons: [HomeIcon, VideosIcon] },
		{ size: 12, icons: [ArrowUpIcon, ArrowDownIcon] },
		{ size: 13, icons: [LinkIcon, UnlinkIcon] },
		{
			size: 14,
			icons: [
				SearchIcon,
				EyeIcon,
				EyeOffIcon,
				LockIcon,
				VolumeIcon,
				VolumeOffIcon,
				MoreIcon,
				WarningIcon,
			],
		},
	];
	for (const { size: defaultSize, icons } of groups)
		for (const Icon of icons) {
			for (const size of [undefined, 11, 16, 28])
				for (const inline of [false, true]) {
					const html = renderToStaticMarkup(
						<Icon size={size} inline={inline} />,
					);
					expect(html).toContain(`width="${size ?? defaultSize}"`);
					expect(html).toContain(`height="${size ?? defaultSize}"`);
					expect(html).toContain('aria-hidden="true"');
				}
		}
});

// 7fa7de848: folding a production step hides its subtree while preserving its controls and their values.
test("a folded step retains its input subtree in every work state", () => {
	for (const status of ["done", "blocked", "todo", "stale"] as const)
		for (const open of [false, true])
			for (const picked of [false, true]) {
				const id = `work-${status}`;
				const html = renderToStaticMarkup(
					<Step
						id={id}
						n={3}
						title="작업"
						state={status}
						status={status}
						open={open}
						picked={picked}
						onActivate={() => {}}
					>
						<input defaultValue={id} />
					</Step>,
				);
				expect(html).toContain(`aria-expanded="${open}"`);
				expect(html).toContain(`aria-controls="step-${id}-body"`);
				expect(html).toContain(
					`id="step-${id}-body"${open ? "" : ' hidden=""'}><input value="${id}"`,
				);
			}
});

// 22258a5dc: interrupted selective writes can leave individual originals as well as an entire draft.
test("every reported leftover is displayed under the same recovery explanation", () => {
	for (let count = 0; count <= 12; count++) {
		const folders = Array.from(
			{ length: count },
			(_, i) => `/fixture/작업 ${i}/previous`,
		);
		const html = renderToStaticMarkup(
			<DraftLeftoverBand
				leftover={{ draft: "/fixture", folders }}
				onRecheck={() => {}}
			/>,
		);
		if (!count) {
			expect(html).toBe("");
			continue;
		}
		expect(html).toContain(
			"그 쓰기 전의 초안이거나 그 쓰기가 바꾸려던 파일의 원래 모습",
		);
		expect(html.match(/data-testid="draft-leftover-folder"/g)).toHaveLength(
			count,
		);
		for (const path of folders) expect(html).toContain(path);
	}
});

// 3f563c114: each unit belongs to its own numeric field through both default and explicit repeat settings.
test("spacing and angle retain their associated units across repeat values", () => {
	const segment = sampleDocument().tracks[0]?.segments[0];
	if (!segment) throw new Error("sample has no segment");
	const editor = new DocumentEditor("fixture");
	for (const spacing of [12, 40, 100, 4000])
		for (const angle of [-180, 0, 90, 180]) {
			const html = renderToStaticMarkup(
				<RepeatFields
					segment={{
						...segment,
						props: {
							...segment.props,
							repeat_mode: "grid",
							repeat_spacing: spacing,
							repeat_angle: angle,
						},
					}}
					editor={editor}
					spacingDefault={10}
					angleDefault={0}
				/>,
			);
			for (const [field, unit] of [
				["repeat_spacing", "px"],
				["repeat_angle", "deg"],
			]) {
				expect(html).toMatch(
					new RegExp(
						`<span class="insp-number"><input[^>]*id="fld-${field}"[^>]*><span class="insp-unit">${unit}</span></span>`,
					),
				);
			}
		}
});

// 9cbddf625: the cut selector names a clip by its media; an ID is an option value, never its visible label.
test("suggested-cut options display each media name across track selections", () => {
	const sample = sampleDocument();
	const editor = new DocumentEditor("fixture");
	for (const track of sample.tracks) {
		for (const name of ["인터뷰", "녹음 2026", "Clip 03"]) {
			const doc = {
				...sample,
				assets: sample.assets.map((a) => ({ ...a, name })),
				tracks: [track],
			};
			const html = renderToStaticMarkup(
				<CutSuggestionsPanel projectId="fixture" doc={doc} editor={editor} />,
			);
			for (const s of track.segments.filter(
				(s) => (s.kind === "video" || s.kind === "audio") && s.source,
			)) {
				expect(html).toMatch(
					new RegExp(`<option[^>]*value="${s.id}"[^>]*>[^<]*${name}</option>`),
				);
			}
		}
	}
});

// 2ff142932: the list owns its navigation hint for any number of review rows.
test("the review header describes the content and only a nonempty list exposes its keyboard hint", () => {
	const sample = reviewDocument();
	for (let n = 0; n <= sample.script.lines.length; n++) {
		const doc = {
			...sample,
			script: { lines: sample.script.lines.slice(0, n) },
		};
		const html = renderToStaticMarkup(
			<Review
				doc={doc}
				editor={new DocumentEditor("fixture")}
				playback={new Playback()}
				selection={new Selection()}
			/>,
		);
		expect(html).toContain("<small>대본 줄과 조각</small>");
		expect(html.includes('title="↑↓로 이동"')).toBe(n > 0);
	}
});

// 67412a0e6: chroma settings need only the color selector when choosing a key, across unset and set colors.
test("chroma settings keep the selection control without a redundant activation hint", () => {
	const doc = sampleDocument();
	const editor = new DocumentEditor("fixture");
	for (const track of doc.tracks)
		for (const segment of track.segments.filter((s) => s.kind === "video")) {
			const asset = doc.assets.find((a) => a.id === segment.asset_id);
			for (const color of [undefined, "#ffffff", "#00ff00", "#00ffff"]) {
				const props =
					color === undefined
						? segment.props
						: { ...segment.props, chroma_color: color };
				const html = renderToStaticMarkup(
					<BackgroundLook
						doc={doc}
						segment={{ ...segment, props }}
						asset={asset}
						editor={editor}
						timeUs={segment.at_us}
						onSeek={() => {}}
					/>,
				);
				expect(html).toContain('data-testid="color-chroma"');
				expect(html).not.toContain("색을 고르면 켜집니다");
			}
		}
});

// 252692bfc, 4785f807e: the path preserves its last component and full title; project details use the shared edit button in all project states.
test("the path label and edit affordance keep their meaning across folder depths, names and canvas sizes", () => {
	const doc = sampleDocument();
	for (const name of ["a", "세로 영상", "여러.점.이름"])
		for (let depth = 0; depth < 5; depth++) {
			const path = ["~", ...Array(depth).fill("parent"), name].join("/");
			const full = path.replace("~", "/fixture/home");
			for (const suffix of ["", "/", "//"]) {
				const label = renderToStaticMarkup(
					<PathText path={path + suffix} full={full} />,
				);
				expect(label).toContain(`title="${full}"`);
				expect(label).toContain(`class="path-tail">${name}</span>`);
			}
			const details = renderToStaticMarkup(
				<ProjectDetails
					doc={{ ...doc, canvas: { ...doc.canvas, width: 320 + depth * 2 } }}
					path={path}
					fullPath={full}
					onModify={() => {}}
				/>,
			);
			const button =
				/<button[^>]*data-testid="project-settings-open"[^>]*>/.exec(
					details,
				)?.[0];
			expect(button).toContain(`class="${buttonClass()}"`);
		}
});

// 2f4c0300f: a segment-backed review note displays the timeline's media name, or the deleted-segment sentence.
test("note anchors keep internal segment ids out of the text shown to reviewers", () => {
	const original = sampleDocument();
	for (const track of original.tracks)
		for (const seg of track.segments.filter(
			(s) => s.kind === "video" || s.kind === "audio",
		)) {
			for (const removed of [false, true]) {
				const id = removed ? "missing-clip-id" : seg.id;
				const name = `소재 ${original.assets.findIndex((asset) => asset.id === seg.asset_id) + 1}`;
				const doc = {
					...original,
					assets: original.assets.map((asset, index) => ({
						...asset,
						name: `소재 ${index + 1}`,
					})),
					notes: [
						{
							id: "fixture-note",
							text: "확인",
							author: "human" as const,
							status: "open" as const,
							at_us: seg.at_us,
							anchor: { segment_id: id, offset_us: 0 },
						},
					],
				};
				const html = renderToStaticMarkup(
					<Review
						doc={doc}
						editor={new DocumentEditor("fixture")}
						playback={new Playback()}
						selection={new Selection()}
					/>,
				);
				const visible = html.replace(/<[^>]+>/g, "");
				expect(visible).toContain(removed ? "지워진 조각" : `조각 ${name}`);
				expect(visible).not.toContain(id);
			}
		}
});
