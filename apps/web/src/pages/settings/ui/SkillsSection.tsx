import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import { useEffect, useId, useRef, useState } from "react";
import {
	SkillPoster,
	skillPicture,
	skillThumbnail,
} from "@/entities/template-card";
import {
	canManageDesktopSkills,
	getSkillDetail,
	manageSkill,
	type SkillDetail,
	type SkillSummary,
	skillDescription,
	skillLabel,
	useSkillCatalog,
} from "@/shared/api/skills.ts";
import {
	errorMessage,
	openSkillSettings,
	settingsItem,
	showSettingsSection,
} from "@/shared/lib";
import {
	BackIcon,
	Button,
	FolderOpenIcon,
	NextIcon,
	PlusIcon,
	RefreshIcon,
	SearchIcon,
	Skeleton,
	SkeletonBlock,
	SkeletonRows,
	TrashIcon,
} from "@/shared/ui";
import { SettingDialog } from "./SettingDialog.tsx";
import { SettingCard, SettingRow } from "./SettingRow.tsx";
import s from "./SkillsSection.module.css";

type Action = Parameters<typeof manageSkill>[0];

function Status({ skill, issue }: { skill: SkillSummary; issue: boolean }) {
	const warning = issue || !skill.description;
	return (
		<span
			className={s.status}
			data-enabled={skill.enabled}
			data-warning={warning}
		>
			{!skill.enabled ? "사용 안 함" : warning ? "확인 필요" : "사용 중"}
		</span>
	);
}

function Summary({ skill }: { skill: SkillSummary }) {
	const label = skillLabel(skill);
	const description = skillDescription(skill);
	const meta = skill.frame
		? [
				"화면 틀 1개",
				...(skill.styles.length
					? [`대본 스타일 ${skill.styles.length}개`]
					: []),
			].join(", ")
		: "지침";
	return (
		<span className={s.summary}>
			<span className={s.identity}>
				<strong>{label}</strong>
				{label !== skill.name && label !== `@${skill.name}` && (
					<code>@{skill.name}</code>
				)}
				<span className={s.meta}>{meta}</span>
			</span>
			{description && description !== label && (
				<span className={s.description}>{description}</span>
			)}
		</span>
	);
}

/** What each script style of the template looks like. To look at only: a video starts from the home's cards. */
function SkillStyles({ skill }: { skill: SkillSummary }) {
	const id = useId();
	if (!skill.styles.length) return null;
	return (
		<section aria-labelledby={id}>
			<h3 className={s.subheading} id={id}>
				대본 스타일 {skill.styles.length}개
			</h3>
			<ul className={s.styles} data-testid="skill-styles">
				{skill.styles.map((style) => {
					const picture = skillPicture(skill, style);
					// a disabled skill's own styles are not in the catalog: the id stands in for the name
					const known = picture?.card?.style;
					return (
						<li key={style} data-style={style}>
							<SkillPoster picture={picture} />
							<strong>{known?.label ?? style}</strong>
							{known && <span>{known.card_summary}</span>}
						</li>
					);
				})}
			</ul>
		</section>
	);
}

function SkillFiles({ skill }: { skill: SkillSummary }) {
	const [detail, setDetail] = useState<SkillDetail>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		void getSkillDetail(skill.name, signal).then(
			(data) => {
				if (signal.aborted) return;
				setDetail(data);
				setError(undefined);
			},
			(reason) => {
				if (signal.aborted) return;
				setDetail(undefined);
				setError(errorMessage(reason));
			},
		);
		return () => controller.abort();
	}, [skill]);
	if (error)
		return (
			<p role="alert" className={s.error}>
				{error}
			</p>
		);
	if (!detail)
		return (
			<Skeleton label="스킬 파일을 불러오는 중…">
				<SkeletonBlock height={96} />
				<SkeletonBlock height={200} />
			</Skeleton>
		);
	return (
		<>
			<SettingCard title="스킬 정보">
				<SettingRow name="출처">
					{skill.bundled ? "기본 제공" : "직접 설치"}
				</SettingRow>
				<SettingRow name="폴더" stacked>
					<code className="selectable">{detail.folder}</code>
				</SettingRow>
				{skill.frame && (
					<SettingRow name="화면 틀" stacked>
						{skillLabel(skill)}
					</SettingRow>
				)}
				{detail.textStyles.length > 0 && (
					<SettingRow name="글자 서식" stacked>
						{detail.textStyles.join(", ")}
					</SettingRow>
				)}
			</SettingCard>
			<SettingCard title="SKILL.md">
				<pre className={`${s.content} selectable`} data-testid="skill-content">
					{detail.content}
				</pre>
			</SettingCard>
			<SettingCard title={`파일 ${detail.files.length}개`}>
				<ul className={`${s.files} selectable`}>
					{detail.files.map((file) => (
						<li key={file}>
							<code>{file}</code>
						</li>
					))}
				</ul>
			</SettingCard>
		</>
	);
}

const defaultRecovery =
	"‘기본 제공본 복원’은 현재 앱에 포함된 버전을 설치합니다. 직접 수정한 내용을 되찾으려면 복원 버튼을 누르지 말고 보관한 스킬 폴더를 Fishcut 데이터 폴더의 skills 안으로 옮긴 뒤 새로 고침하세요.";

// Installation reserves every built-in frame id, regardless of the local folder's origin.
function restoreInstructions(name: string) {
	return BUNDLED_TEMPLATES.frames.some((frame) => frame.id === name)
		? defaultRecovery
		: "복구하려면 ‘폴더에서 설치’에서 보관한 스킬 폴더를 선택하세요. 손상된 파일은 먼저 수정해야 합니다.";
}

function RemovalDialog({
	name,
	onCancel,
	onRemove,
}: {
	name: string;
	onCancel(): void;
	onRemove(): void;
}) {
	return (
		<SettingDialog
			title={`${name} 스킬을 제거할까요?`}
			description="스킬 폴더를 removed-skills에 보관합니다. 잠시 쓰지 않으려면 ‘사용 중지’로 폴더를 원래 위치에 둘 수 있습니다."
			onClose={onCancel}
			footer={
				<>
					<Button data-autofocus onClick={onCancel}>
						취소
					</Button>
					<Button
						className="setting-danger"
						data-testid="skill-remove-confirm"
						onClick={onRemove}
					>
						제거
					</Button>
				</>
			}
		>
			<p className={s.note}>{restoreInstructions(name)}</p>
		</SettingDialog>
	);
}

export function SkillsSection({ skillName }: { skillName?: string }) {
	const { skills, diagnostics, loading, error, refresh } = useSkillCatalog();
	const desktop = canManageDesktopSkills();
	const [query, setQuery] = useState("");
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const [failure, setFailure] = useState("");
	const [removing, setRemoving] = useState<string>();
	const [archived, setArchived] = useState<string>();
	const top = useRef<HTMLDivElement>(null);
	const selected = skills.find((item) => item.name === skillName);
	const term = query.trim().toLowerCase();
	const matches = skills.filter((item) =>
		[
			`@${item.name}`,
			skillLabel(item),
			skillDescription(item),
			item.frame,
			...item.styles,
		]
			.join(" ")
			.toLowerCase()
			.includes(term),
	);
	const problems = new Set(
		diagnostics.filter((item) => !item.notice).map((item) => item.name),
	);
	const enabled = skills.filter(
		(item) => item.enabled && item.description,
	).length;
	const issues = diagnostics.filter(
		(item) => !skillName || item.name === skillName || item.name === "skills",
	);
	useEffect(() => {
		if (skillName) top.current?.scrollIntoView({ block: "start" });
	}, [skillName]);

	const restorable = (name: string | undefined) =>
		issues.some((item) => item.restorable && item.name === name);

	const reset = () => {
		setMessage("");
		setArchived(undefined);
		setFailure("");
	};
	async function run(action: Action, name?: string) {
		if (busy) return;
		setBusy(true);
		reset();
		try {
			const result = await manageSkill(action, name);
			if (!top.current || result.canceled) return;
			if (!result.ok)
				throw new Error(result.error || "스킬을 변경하지 못했습니다.");
			if (action === "restore") {
				setQuery("");
				setMessage(`${name} 스킬을 현재 앱의 기본 제공본으로 복원했습니다.`);
			}
			if (action === "install") {
				setQuery("");
				setMessage(`${result.name ?? "스킬"} 설치를 마쳤습니다.`);
			}
			if (
				action === "remove" &&
				name &&
				settingsItem(location.hash, "skills") === name
			) {
				setArchived(name);
				setMessage(
					[`${name} 스킬을 보관했습니다.`, result.archived_path]
						.filter(Boolean)
						.join("\n"),
				);
				showSettingsSection("skills");
			}
		} catch (reason) {
			setFailure(errorMessage(reason));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div data-testid="skills-settings" className={s.root} ref={top}>
			<div className={s.toolbar}>
				{skillName ? (
					<Button
						variant="ghost"
						icon={<BackIcon />}
						data-testid="skill-back"
						onClick={() => {
							reset();
							showSettingsSection("skills");
						}}
					>
						스킬 목록
					</Button>
				) : (
					<label className={s.search}>
						<SearchIcon />
						<input
							type="search"
							data-testid="skill-search"
							aria-label="스킬 검색"
							placeholder="이름, 설명, 대본 스타일 검색"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					</label>
				)}
				<div className={s.actions}>
					<Button
						variant="ghost"
						icon={<RefreshIcon size={14} />}
						aria-label="스킬 새로 고침"
						title="새로 고침"
						data-testid="skill-refresh"
						disabled={busy || loading}
						onClick={() => {
							reset();
							refresh();
						}}
					/>
					{desktop && !skillName && (
						<Button
							icon={<PlusIcon size={14} />}
							disabled={busy}
							data-testid="skill-install"
							onClick={() => void run("install")}
						>
							폴더에서 설치
						</Button>
					)}
				</div>
			</div>
			{message && (
				<p className={`${s.note} ${s.receipt} selectable`} role="status">
					{message}
					{archived &&
						!restorable(archived) &&
						`\n${restoreInstructions(archived)}`}
				</p>
			)}
			{(failure || error) && (
				<p className={s.error} role="alert">
					{failure || error}
				</p>
			)}
			{loading && !skills.length && (
				<Skeleton label="스킬 목록을 불러오는 중…">
					<SkeletonRows count={5} picture />
				</Skeleton>
			)}
			{!desktop && (
				<p className={s.note}>
					설치, 사용 설정, 제거와 복원은 이 Mac의 Fishcut 앱에서 할 수 있습니다.
				</p>
			)}
			{issues.length > 0 && (
				<SettingCard title="확인할 항목">
					{issues.map((item) => (
						<SettingRow
							key={`${item.name}-${item.message}`}
							name={
								item.restorable
									? `${item.name} 기본 스킬이 없습니다.`
									: item.notice
										? `안내 - ${item.name}`
										: item.name
							}
							description={item.restorable ? defaultRecovery : item.message}
						>
							{desktop && item.restorable && !selected && (
								<Button
									data-testid={`skill-restore-${item.name}`}
									disabled={busy || loading}
									onClick={() => void run("restore", item.name)}
								>
									기본 제공본 복원
								</Button>
							)}
						</SettingRow>
					))}
				</SettingCard>
			)}
			{skillName ? (
				selected ? (
					<div data-testid="skill-detail" className={s.detail}>
						<div className={s.heading}>
							<h3>{skillLabel(selected)}</h3>
							{skillLabel(selected) !== selected.name && (
								<code className={s.handle}>@{selected.name}</code>
							)}
							<Status skill={selected} issue={problems.has(selected.name)} />
						</div>
						{selected.description && (
							<p className={s.note}>{skillDescription(selected)}</p>
						)}
						{desktop && (
							<div className={s.actions}>
								<Button
									disabled={busy}
									icon={<FolderOpenIcon size={14} />}
									data-testid="skill-open"
									onClick={() => void run("open", selected.name)}
								>
									폴더 열기
								</Button>
								<Button
									disabled={busy || loading}
									data-testid="skill-toggle"
									onClick={() =>
										void run(
											selected.enabled ? "disable" : "enable",
											selected.name,
										)
									}
								>
									{selected.enabled ? "사용 중지" : "사용하기"}
								</Button>
								<Button
									variant="ghost"
									disabled={busy}
									className="setting-danger"
									icon={<TrashIcon size={14} />}
									data-testid="skill-remove"
									onClick={() => setRemoving(selected.name)}
								>
									제거
								</Button>
							</div>
						)}
						<SkillStyles skill={selected} />
						<SkillFiles key={selected.name} skill={selected} />
						{removing === selected.name && (
							<RemovalDialog
								name={selected.name}
								onCancel={() => setRemoving(undefined)}
								onRemove={() => {
									setRemoving(undefined);
									void run("remove", selected.name);
								}}
							/>
						)}
					</div>
				) : (
					!loading &&
					!error &&
					!restorable(skillName) && (
						<p role="status" className={s.note}>
							{skillName} 스킬을 찾지 못했습니다. 설치한 폴더를 확인하고 새로
							고침하세요.
						</p>
					)
				)
			) : (
				!error &&
				(!loading || skills.length > 0) && (
					<SettingCard title={`사용 중 ${enabled}개 / 전체 ${skills.length}개`}>
						{matches.map((item) => (
							<button
								key={item.name}
								type="button"
								className={s.row}
								data-testid={`skill-row-${item.name}`}
								onClick={() => {
									reset();
									openSkillSettings(item.name);
								}}
							>
								<SkillPoster picture={skillThumbnail(item)} />
								<Summary skill={item} />
								<Status skill={item} issue={problems.has(item.name)} />
								<NextIcon />
							</button>
						))}
						{!matches.length && (
							<SettingRow
								name={
									skills.length
										? "검색 결과가 없습니다."
										: "설치한 스킬이 없습니다."
								}
								description={
									skills.length
										? "다른 이름이나 설명으로 검색하세요."
										: "SKILL.md가 들어 있는 폴더를 선택해 설치하세요."
								}
							/>
						)}
					</SettingCard>
				)
			)}
		</div>
	);
}
