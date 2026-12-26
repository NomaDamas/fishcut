// The 3D cut fields of the inspector (#837; glossary 키트 모듈, 다시 만들기). For a segment a 3D stage job made, the
// fields come from the kit's module.json (`GET /api/stage3d/kit`): one picker per module kind (배경 세트, 카메라, 모션,
// 재질, 소품), named in the screen's language, and the chosen module's values under it. Every change is one
// `stage3d.set_cut` (one history entry) and renders nothing: the preview keeps the clip it has until the person presses
// 다시 만들기 (`visual3d.regenerate_cut`), which renders the cut with the choices and keeps them on the segment. The same
// input is not rendered twice (the daemon's clip cache).
import {
	effectiveStage3dCut,
	stage3dBaseCut,
	stage3dCutChanged,
} from "@fishcut/core/commands";
import type { Asset, Segment } from "@fishcut/core/document";
import type { Json, Stage3dModuleKind } from "@fishcut/core/kernel";
import {
	STAGE3D_EDITABLE_TYPES,
	type Stage3dKit,
	type Stage3dParamSpec,
	stage3dKitModule,
	stage3dModuleOf,
} from "@fishcut/core/providers/visual/stage3d-kit-schema";
import { useEffect, useState } from "react";
import type { DocumentEditor } from "@/features/edit";
import { daemon, type JobRecord, jobStatusText, runJob } from "@/shared/api";
import { errorMessage, jobErrorMessage } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { LoaderIcon } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import { useDraftField } from "./inputs.tsx";

/** The kinds in the order a person reads a cut: where, how it is seen, what moves, the look, the thing. */
const KINDS: readonly { kind: Stage3dModuleKind; label: string }[] = [
	{ kind: "stage", label: "배경 세트" },
	{ kind: "camera", label: "카메라" },
	{ kind: "motion", label: "모션" },
	{ kind: "look", label: "재질" },
	{ kind: "prop", label: "소품" },
];

type Obj = { readonly [key: string]: Json };
const isObj = (v: unknown): v is Obj =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** The screen's language (the page's <html lang>) picks a module's ko or en name. */
function words(w: { ko: string; en: string } | undefined): string {
	if (!w) return "";
	return document.documentElement.lang.startsWith("ko") ? w.ko : w.en;
}

/** A text or number field that sends once, on Enter or when it loses focus, and only when the value changed. */
function DraftInput({
	testId,
	label,
	value,
	onCommit,
	...input
}: {
	testId: string;
	label: string;
	value: string;
	type: "text" | "number";
	min?: number;
	max?: number;
	step?: number;
	onCommit: (v: string) => void;
}) {
	const { field } = useDraftField(value, (typed) => {
		if (typed !== value) onCommit(typed);
	});
	return (
		<input
			className="insp-input mono"
			data-testid={testId}
			aria-label={label}
			{...input}
			{...field}
		/>
	);
}

export function Stage3dCutFields({
	segment,
	asset,
	editor,
}: {
	segment: Segment;
	asset: Asset;
	editor: DocumentEditor;
}) {
	const [kit, setKit] = useState<Stage3dKit | null>(null);
	const { error, setError, run } = useWork();
	const [job, setJob] = useState<JobRecord | null>(null);
	useEffect(
		() =>
			whileLive(daemon.stage3dKit(), setKit, (e) => setError(errorMessage(e))),
		[setError],
	);
	const base = stage3dBaseCut(asset);
	if (!base) return null;
	const k = kit ?? undefined;
	const edits = segment.stage3d_cut;
	const cut = effectiveStage3dCut(base, edits, k);
	const changed = stage3dCutChanged(base, edits, k);
	const rendering =
		asset.kind === "placeholder" ||
		job?.status === "queued" ||
		job?.status === "running";

	const send = (
		body: { set?: { [key: string]: Json }; params?: { [key: string]: Json } },
		label: string,
	) =>
		void editor.apply(
			{
				type: "stage3d.set_cut",
				params: { segment_id: segment.id, ...body },
			},
			label,
		);

	const remake = () =>
		run(async () => {
			await runJob(
				editor.projectId,
				"visual3d.regenerate_cut",
				{ segment_id: segment.id },
				setJob,
			);
		});

	const valueField = (
		kind: Stage3dModuleKind,
		label: string,
		name: string,
		spec: Stage3dParamSpec,
	) => {
		const given = isObj(cut.params) ? cut.params[kind] : undefined;
		const set = isObj(given) && name in given;
		const value = set ? (given as Obj)[name] : spec.default;
		const id = `stage3d-${kind}-${name}`;
		const commit = (v: Json) =>
			send(
				{ params: { [kind]: { [name]: v } } },
				`${label} ${words(spec.label)} 바꾸기`,
			);
		const field = { testId: id, label: words(spec.label) };
		let input: React.ReactNode;
		if (!(STAGE3D_EDITABLE_TYPES as readonly string[]).includes(spec.type))
			input = (
				<span className="dim" data-testid={id}>
					3D 무대 파일에서 고칩니다
				</span>
			);
		else if (spec.type === "boolean")
			input = (
				<input
					type="checkbox"
					data-testid={id}
					aria-label={field.label}
					checked={value === true}
					onChange={(e) => commit(e.currentTarget.checked)}
				/>
			);
		else if (spec.type === "enum")
			input = (
				<Select
					className="insp-input"
					data-testid={id}
					aria-label={field.label}
					value={String(value)}
					onPick={(name) => {
						const picked = spec.enum?.find((x) => String(x) === name);
						if (picked !== undefined) commit(picked);
					}}
					options={spec.enum?.map((x) => [String(x), String(x)])}
				/>
			);
		else if (spec.type === "number" || spec.type === "integer")
			input = (
				<DraftInput
					{...field}
					type="number"
					value={String(value)}
					min={spec.min}
					max={spec.max}
					step={spec.type === "integer" ? 1 : 0.1}
					onCommit={(v) => {
						const n = Number(v);
						if (v.trim() === "" || !Number.isFinite(n)) return;
						const lo = spec.min ?? -Infinity;
						const hi = spec.max ?? Infinity;
						const clamped = Math.min(hi, Math.max(lo, n));
						commit(spec.type === "integer" ? Math.round(clamped) : clamped);
					}}
				/>
			);
		else if (spec.type === "strings")
			input = (
				<DraftInput
					{...field}
					type="text"
					value={Array.isArray(value) ? value.join(", ") : ""}
					onCommit={(v) => {
						const list = v
							.split(",")
							.map((x) => x.trim())
							.filter(Boolean);
						if (list.length > 0) commit(list);
					}}
				/>
			);
		else
			input = (
				<DraftInput
					{...field}
					type="text"
					value={typeof value === "string" ? value : ""}
					onCommit={(v) =>
						commit(spec.type === "color" ? v.replace(/^#/, "") : v)
					}
				/>
			);
		return (
			<div
				key={id}
				className={`insp-row insp-edit insp-stack-row${set ? "" : " is-default"}`}
				data-field={`stage3d_cut.params.${kind}.${name}`}
			>
				<dt>{words(spec.label)}</dt>
				<dd className="insp-edit-cell" data-value={JSON.stringify(value)}>
					{input}
				</dd>
			</div>
		);
	};

	return (
		<details className="insp-section" open data-testid="stage3d-cut">
			<summary>3D 컷</summary>
			<div className="insp-section-body">
				{kit ? (
					<dl className="insp-group">
						{KINDS.map(({ kind, label }) => {
							const chosen = stage3dModuleOf(cut, kind, k);
							const module = stage3dKitModule(k, kind, chosen);
							const options = kit.modules.filter((m) => m.kind === kind);
							return [
								<div
									key={kind}
									className={`insp-row insp-edit${edits?.[kind] === undefined ? " is-default" : ""}`}
									data-field={`stage3d_cut.${kind}`}
									title={words(module?.description)}
								>
									<dt>{label}</dt>
									<dd className="insp-edit-cell" data-value={chosen ?? ""}>
										<Select
											className="insp-input"
											data-testid={`stage3d-${kind}`}
											aria-label={label}
											value={chosen ?? ""}
											onPick={(id) =>
												send({ set: { [kind]: id } }, `${label} 바꾸기`)
											}
											options={options.map((m) => [m.id, words(m.name)])}
										>
											{chosen && !module ? (
												<option value={chosen}>{chosen}</option>
											) : null}
										</Select>
									</dd>
								</div>,
								...Object.entries(module?.params ?? {}).map(([name, spec]) =>
									valueField(kind, label, name, spec),
								),
							];
						})}
					</dl>
				) : error ? null : (
					<small className="dim">
						<LoaderIcon spinning inline size={12} /> 키트 모듈을 읽는 중
					</small>
				)}
				<div className="insp-stage3d-remake">
					{changed ? (
						<small data-testid="stage3d-changed">
							값을 바꿨습니다. 다시 만들기를 눌러야 그림이 바뀝니다.
						</small>
					) : null}
					<button
						type="button"
						data-testid="stage3d-remake"
						disabled={rendering || !changed}
						title={
							changed
								? "고른 값으로 이 컷을 다시 그립니다"
								: "바뀐 값이 없습니다: 같은 입력은 다시 그리지 않습니다"
						}
						onClick={() => void remake()}
					>
						{rendering ? (
							<>
								{job?.status === "failed" ||
								job?.status === "canceled" ? null : (
									<LoaderIcon spinning inline size={12} />
								)}{" "}
								다시 만드는 중
							</>
						) : (
							"다시 만들기"
						)}
					</button>
					{job && job.status !== "done" ? (
						<small className="dim" data-testid="stage3d-remake-status">
							{job.status === "failed"
								? `실패: ${jobErrorMessage(job) ?? "원인을 알 수 없습니다"}`
								: (job.message ?? jobStatusText(job.status))}
						</small>
					) : null}
					{error ? (
						<small className="reference-error" role="alert">
							{error}
						</small>
					) : null}
				</div>
			</div>
		</details>
	);
}
