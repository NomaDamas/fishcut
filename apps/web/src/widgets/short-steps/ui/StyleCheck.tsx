// The style check as the foot of 만들기: one line (name, result count, button) always in view under the scrolling
// steps. The result list opens only when that row is pressed: what to fix first, the checks that pass folded into
// one line. A result older than the document says so on the row (the person checks again).
import type { VideoDocument } from "@fishcut/core/document";
import type { Style } from "@fishcut/core/templates";
import { useState } from "react";
import { daemon, type StyleReport } from "@/shared/api";
import { useWork } from "@/shared/lib/use-work.ts";
import {
	AlertIcon,
	Button,
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CloseIcon,
} from "@/shared/ui";

type Check = StyleReport["checks"][number];

/** #1010: a check by the style's own (Korean) checklist line that names it, else the check's message. */
const checkName = (report: StyleReport, c: Check) =>
	report.checklist.find((l) => (l.check ?? "").split(/,\s*/).includes(c.id))
		?.item ?? c.message;

/** What the check measured and what the style allows, so a failing row says what to change. An empty value is 없음. */
const measured = (c: Check) =>
	[
		c.value === undefined ? "" : `지금 ${c.value === "" ? "없음" : c.value}`,
		c.limit !== undefined ? `기준 ${c.limit}` : "",
	]
		.filter(Boolean)
		.join(", ");

export function StyleCheck({
	projectId,
	doc,
	style,
}: {
	projectId: string;
	doc: VideoDocument;
	style: Style;
}) {
	const [report, setReport] = useState<StyleReport | null>(null);
	const [checked, setChecked] = useState<VideoDocument | null>(null);
	// the result list opens only when the row is pressed
	const [open, setOpen] = useState(false);
	const { busy, error, run } = useWork();
	const check = () =>
		run(async () => {
			setReport(await daemon.styleCheck(projectId, style.id));
			setChecked(doc);
		});

	const outdated = report !== null && checked !== doc;
	const failing = report?.checks.filter((c) => !c.ok) ?? [];
	const passing = report?.checks.filter((c) => c.ok) ?? [];
	const errors = failing.filter((c) => c.level === "error").length;

	const summary = report
		? report.ok
			? `통과${failing.length ? `, 경고 ${failing.length}개` : ""}`
			: `고칠 것 ${errors}개${failing.length > errors ? `, 경고 ${failing.length - errors}개` : ""}`
		: "검사 전";
	const head = (
		<>
			<strong>대본 스타일 검사</strong>
			<span
				className={`step-check-result ${report ? (report.ok ? "ok" : "bad") : "dim"}`}
				data-testid="style-summary"
			>
				{summary}
			</span>
			{outdated ? (
				<span className="step-check-old dim" data-testid="style-outdated">
					영상이 바뀜
				</span>
			) : null}
		</>
	);

	return (
		<section
			className="step-check"
			data-testid="step-check"
			data-done={report?.ok ? "1" : "0"}
			data-open={report && open ? "1" : "0"}
			aria-label="대본 스타일 검사"
		>
			<div className="step-check-head">
				{report ? (
					<button
						type="button"
						className="step-check-toggle"
						data-testid="style-toggle"
						aria-expanded={open}
						aria-controls="style-report"
						onClick={() => setOpen(!open)}
					>
						{open ? (
							<ChevronDownIcon size={12} inline />
						) : (
							<ChevronRightIcon size={12} inline />
						)}
						{head}
					</button>
				) : (
					<div className="step-check-toggle">{head}</div>
				)}
				<Button
					data-testid="style-check"
					disabled={busy}
					onClick={() => void check()}
				>
					{report ? "다시 검사" : "검사"}
				</Button>
			</div>
			{error ? <p className="warn step-hint">{error}</p> : null}
			{report && open ? (
				<ul
					id="style-report"
					className="check-list"
					data-testid="style-report"
					data-ok={report.ok ? "1" : "0"}
				>
					{failing.map((c) => (
						<li
							key={c.id}
							className={c.level === "error" ? "bad" : "warn"}
							data-check={c.id}
							data-ok="0"
							title={c.message}
						>
							<span className="check-name">
								{c.level === "error" ? (
									<CloseIcon size={12} inline />
								) : (
									<AlertIcon size={12} inline />
								)}{" "}
								{checkName(report, c)}
							</span>
							{measured(c) ? (
								<span className="check-value" data-testid="check-value">
									{measured(c)}
								</span>
							) : null}
						</li>
					))}
					{passing.length > 0 ? (
						<li className="ok">
							<details>
								<summary>통과한 항목 {passing.length}개</summary>
								<ul className="check-list">
									{passing.map((c) => (
										<li
											key={c.id}
											className="ok"
											data-check={c.id}
											data-ok="1"
											title={c.message}
										>
											<CheckIcon size={12} inline /> {checkName(report, c)}
										</li>
									))}
								</ul>
							</details>
						</li>
					) : null}
				</ul>
			) : null}
		</section>
	);
}
