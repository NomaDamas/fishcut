// Project details and the project settings window (CapCut-style, #1141, glossary 프로젝트 설정). With nothing picked
// the 속성 area shows the project's details (name, folder, screen ratio, size, frame rate) and 수정하기; the window
// changes the name, the screen ratio and the frame rate and saves them as one history entry (core canvas.set and
// document.set_name). The ratios are core's CANVAS_RATIOS (wide, tall, square, with separators), plus 원본 (the
// first picture or video's size) when the project has one. A frame project keeps its frame's size (the frame's
// regions are pixel places), so its ratio list is off with that reason; its frame rate can still change.
import {
	CANVAS_RATIOS,
	type CanvasRatio,
	canvasSizeOf,
	FRAME_RATES,
	originalCanvasSize,
	ratioOfCanvas,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	Fragment,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { DocumentEditor } from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import { useWorkspacePaneVisible } from "@/shared/lib";
import { Button, ChevronDownIcon, PathText } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";

const fpsLabel = (fps: { num: number; den: number }) => {
	const v = fps.num / fps.den;
	return `${Number.isInteger(v) ? v : v.toFixed(2)} fps`;
};

type Size = { width: number; height: number };
const sameSize = (a: Size, b: Size) =>
	a.width === b.width && a.height === b.height;

/** "9:16", "원본" or the bare size when the canvas matches no listed ratio. */
export function ratioLabel(doc: VideoDocument): string {
	const r = ratioOfCanvas(doc.canvas);
	if (r) return r.label;
	const o = originalCanvasSize(doc.assets);
	if (o && sameSize(o, doc.canvas)) return "원본";
	return `${doc.canvas.width}:${doc.canvas.height}`;
}

export interface ProjectDetailsProps {
	doc: VideoDocument;
	/** The project folder as the toolbar shows it (`~` for home) and in full. */
	path?: string;
	fullPath?: string;
	onModify(): void;
	/** What else belongs to the project, under its facts (the page's 격자 and 안내선, #2595). */
	children?: ReactNode;
}

/** The 속성 area with nothing picked (CapCut's project details). */
export function ProjectDetails({
	doc,
	path,
	fullPath,
	onModify,
	children,
}: ProjectDetailsProps) {
	const folder = path && <PathText path={path} full={fullPath ?? path} />;
	const rows: [string, string | undefined, ReactNode][] = [
		["이름", "name", doc.name],
		["저장 위치", undefined, folder || "데몬 프로젝트 폴더"],
		["화면 비율", "ratio", ratioLabel(doc)],
		["해상도", "size", `${doc.canvas.width} × ${doc.canvas.height}`],
		["프레임 속도", "fps", fpsLabel(doc.canvas.fps)],
	];
	return (
		<section
			className="project-details"
			aria-label="프로젝트 세부 정보"
			data-testid="project-details"
		>
			<header className="project-details-head">
				<b>세부 정보</b>
				{/* the action sits in the head, beside what it edits, not at the foot of an empty panel (#2092) */}
				<Button data-testid="project-settings-open" onClick={onModify}>
					수정하기
				</Button>
			</header>
			<dl className="project-details-rows">
				{rows.map(([key, id, value]) => (
					<Fragment key={key}>
						<dt className="project-details-key">{key}</dt>
						<dd
							className="project-details-value"
							data-testid={id && `project-details-${id}`}
						>
							{value}
						</dd>
					</Fragment>
				))}
			</dl>
			{children}
		</section>
	);
}

/** A small outline of the ratio's shape, like the list's icons. */
function RatioShape({ w, h }: { w: number; h: number }) {
	const s = 14 / Math.max(w, h);
	return (
		<span className="ratio-shape" aria-hidden="true">
			<i style={{ width: `${w * s}px`, height: `${h * s}px` }} />
		</span>
	);
}

interface Choice extends Size {
	id: string;
	label: string;
	group: CanvasRatio["group"] | "original";
}

export interface ProjectSettingsProps {
	doc: VideoDocument;
	editor: DocumentEditor;
	path?: string;
	fullPath?: string;
	open: boolean;
	onClose(): void;
}

export function ProjectSettings({
	doc,
	editor,
	path,
	fullPath,
	open,
	onClose,
}: ProjectSettingsProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const paneVisible = useWorkspacePaneVisible();
	const listRef = useRef<HTMLDivElement>(null);
	const ratioButton = useRef<HTMLButtonElement>(null);
	const choices = useMemo<Choice[]>(() => {
		const original = originalCanvasSize(doc.assets);
		return [
			...(original
				? [
						{
							id: "original",
							label: "원본",
							...original,
							group: "original" as const,
						},
					]
				: []),
			...CANVAS_RATIOS.map((r) => ({
				id: r.id,
				label: r.label,
				...canvasSizeOf(r),
				group: r.group,
			})),
		];
	}, [doc.assets]);
	const saved = () => ({
		name: doc.name,
		ratio: choices.find((c) => sameSize(c, doc.canvas))?.id ?? "",
		fps: `${doc.canvas.fps.num}/${doc.canvas.fps.den}`,
	});
	const [draft, setDraft] = useState(saved);
	const { name, ratio, fps } = draft;
	const [listOpen, setListOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const framed = !!doc.frame;
	// a pick, Escape or Tab closes the ratio list and gives the focus back to its button (#1701)
	const closeList = () => {
		setListOpen(false);
		ratioButton.current?.focus({ preventScroll: true });
	};
	const pickRatio = (id: string) => {
		setDraft({ ...draft, ratio: id });
		closeList();
	};

	// opening the window starts from the document's values
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the window opens, not on every edit
	useEffect(() => {
		if (open) {
			setDraft(saved());
			setListOpen(false);
		}
	}, [open]);
	useLayoutEffect(() => {
		const d = dialog.current;
		if (!d) return;
		if (open && paneVisible && !d.open) d.showModal();
		else if ((!open || !paneVisible) && d.open) d.close();
	}, [open, paneVisible]);

	useEffect(() => {
		const list = listRef.current;
		if (listOpen && list)
			(
				list.querySelector<HTMLElement>('[aria-selected="true"]') ??
				list.querySelector<HTMLElement>('[role="option"]')
			)?.focus();
	}, [listOpen]);

	const picked = choices.find((c) => c.id === ratio);
	// the list's groups (원본, wide, tall, square), each a listbox group with a line above all but the first
	const groups: Choice[][] = [];
	for (const c of choices) {
		const last = groups.at(-1);
		if (last?.[0]?.group === c.group) last.push(c);
		else groups.push([c]);
	}
	const [fpsNum, fpsDen] = fps.split("/").map(Number) as [number, number];
	// core FRAME_RATES, the list the export dialog offers too; a fraction not listed shows as itself
	const fpsChoices = FRAME_RATES.map((f) => `${f.fps.num}/${f.fps.den}`);
	if (!fpsChoices.includes(fps)) fpsChoices.push(fps);

	const save = async () => {
		const commands: CommandJson[] = [];
		const trimmed = name.trim();
		if (trimmed && trimmed !== doc.name)
			commands.push({ type: "document.set_name", params: { name: trimmed } });
		const sizeChanged = !!picked && !sameSize(picked, doc.canvas);
		const fpsChanged =
			fpsNum !== doc.canvas.fps.num || fpsDen !== doc.canvas.fps.den;
		if (sizeChanged || fpsChanged)
			commands.push({
				type: "canvas.set",
				params: {
					...(sizeChanged
						? { width: picked.width, height: picked.height }
						: {}),
					...(fpsChanged ? { fps_num: fpsNum, fps_den: fpsDen } : {}),
				},
			});
		if (commands.length === 0) {
			onClose();
			return;
		}
		setSaving(true);
		const r = await editor.apply(commands, "프로젝트 설정");
		setSaving(false);
		if (r) onClose();
	};

	const moveIn = (e: React.KeyboardEvent<HTMLDivElement>) => {
		const items = Array.from(
			e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'),
		);
		const at = items.indexOf(document.activeElement as HTMLElement);
		const go = (i: number) => items[(i + items.length) % items.length]?.focus();
		if (e.key === "ArrowDown") go(at + 1);
		else if (e.key === "ArrowUp") go(at - 1);
		else if (e.key === "Home") go(0);
		else if (e.key === "End") go(items.length - 1);
		else if (e.key === "Escape") {
			closeList();
			e.stopPropagation();
		} else if (e.key === "Tab") {
			// the next Tab stop is the one after the button
			closeList();
			return;
		} else return;
		e.preventDefault();
	};

	return (
		<dialog
			ref={dialog}
			className="project-settings"
			aria-labelledby="project-settings-title"
			data-testid="project-settings"
			onClose={() => {
				if (paneVisible && !dialog.current?.open) onClose();
			}}
			onCancel={(e) => {
				if (listOpen) {
					e.preventDefault();
					closeList();
				}
			}}
		>
			<header className="project-settings-head">
				<h2 id="project-settings-title">프로젝트 설정</h2>
			</header>
			<div className="project-settings-body">
				<div className="project-settings-card">
					<label className="project-settings-row">
						<span>이름</span>
						<input
							className="field-input"
							value={name}
							data-testid="project-settings-name"
							onChange={(e) =>
								setDraft({ ...draft, name: e.currentTarget.value })
							}
						/>
					</label>
					<div className="project-settings-row">
						<span>저장 위치</span>
						<span className="project-settings-path">
							{path ? <PathText path={path} full={fullPath ?? path} /> : "-"}
						</span>
					</div>
				</div>
				<h3 className="project-settings-group">타임라인 설정</h3>
				<div className="project-settings-card">
					<div className="project-settings-row">
						<span id="project-settings-ratio-label">화면 비율</span>
						<div className="ratio-picker">
							<button
								ref={ratioButton}
								type="button"
								className="field-input ratio-picker-button"
								aria-haspopup="listbox"
								aria-expanded={listOpen}
								aria-labelledby="project-settings-ratio-label project-settings-ratio-value"
								data-testid="project-settings-ratio"
								disabled={framed}
								onClick={() => setListOpen(!listOpen)}
							>
								<span id="project-settings-ratio-value">
									{picked?.label ?? `${doc.canvas.width}:${doc.canvas.height}`}
								</span>
								<ChevronDownIcon />
							</button>
							{listOpen ? (
								<div
									ref={listRef}
									className="ratio-list"
									role="listbox"
									aria-labelledby="project-settings-ratio-label"
									data-testid="project-settings-ratio-list"
									tabIndex={-1}
									onKeyDown={moveIn}
								>
									{groups.map((group) => (
										// biome-ignore lint/a11y/useSemanticElements: a listbox holds options and option groups; a fieldset is a form group
										<div
											key={group[0]?.id}
											role="group"
											className="ratio-list-group"
										>
											{group.map((c) => (
												<div
													key={c.id}
													role="option"
													tabIndex={-1}
													aria-selected={c.id === ratio}
													className="ratio-option"
													data-testid={`project-ratio-${c.id}`}
													onClick={() => pickRatio(c.id)}
													onKeyDown={(e) => {
														if (e.key === "Enter" || e.key === " ") {
															e.preventDefault();
															pickRatio(c.id);
														}
													}}
												>
													<span>{c.label}</span>
													<small>
														{c.width}×{c.height}
													</small>
													<RatioShape w={c.width} h={c.height} />
												</div>
											))}
										</div>
									))}
								</div>
							) : null}
						</div>
					</div>
					{framed ? (
						<p
							className="project-settings-note"
							data-testid="project-settings-framed"
						>
							화면 틀로 만든 프로젝트는 틀의 크기({doc.canvas.width} ×{" "}
							{doc.canvas.height})를 씁니다. 틀의 배치가 그 크기의 픽셀 자리이기
							때문입니다.
						</p>
					) : null}
					<div className="project-settings-row">
						<span>해상도</span>
						<span data-testid="project-settings-size">
							{picked
								? `${picked.width} × ${picked.height}`
								: `${doc.canvas.width} × ${doc.canvas.height}`}
						</span>
					</div>
					<Select
						labelClass="project-settings-row"
						label={<span>프레임 속도</span>}
						value={fps}
						data-testid="project-settings-fps"
						onPick={(next) => setDraft({ ...draft, fps: next })}
						options={fpsChoices.map((f) => {
							const [num, den] = f.split("/").map(Number) as [number, number];
							return [f, fpsLabel({ num, den })];
						})}
					/>
				</div>
			</div>
			<footer className="project-settings-foot">
				<Button data-testid="project-settings-cancel" onClick={onClose}>
					취소
				</Button>
				<Button
					variant="primary"
					data-testid="project-settings-save"
					disabled={saving || !name.trim()}
					onClick={() => void save()}
				>
					저장
				</Button>
			</footer>
		</dialog>
	);
}
