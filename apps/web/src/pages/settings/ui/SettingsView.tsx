import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { canViewSkills } from "@/shared/api/skills.ts";
import {
	canManagePhones,
	closeSettings,
	findSettings,
	SETTINGS_GROUPS,
	SETTINGS_SECTIONS,
	type SettingsSection,
	settingsOf,
	showSettingsSection,
	useSettingsItem,
	useWorkspaceHash,
} from "@/shared/lib";
import {
	AudioIcon,
	BackIcon,
	Button,
	DisplayIcon,
	InfoIcon,
	KeyboardIcon,
	KeyIcon,
	MediaIcon,
	PhoneIcon,
	PlugIcon,
	SearchIcon,
	SkillIcon,
	TerminalIcon,
	UploadIcon,
} from "@/shared/ui";
import { ProviderBrowser } from "@/shared/ui/ProviderBrowser.tsx";
import { Select } from "@/shared/ui/Select.tsx";
import { AboutSection } from "./AboutSection.tsx";
import { ApiKeysSection } from "./ApiKeysSection.tsx";
import { AppearanceSection } from "./AppearanceSection.tsx";
import { ExternalAgentsSection } from "./ExternalAgentsSection.tsx";
import { ModelConnectionsSection } from "./ModelConnectionsSection.tsx";
import { PhoneSection } from "./PhoneSection.tsx";
import { PiModelsSection } from "./PiModelsSection.tsx";
import { PublishingSection } from "./PublishingSection.tsx";
import { SettingCard, SettingsSectionTitle } from "./SettingRow.tsx";
import { ShortcutsSection } from "./ShortcutsSection.tsx";
import { SkillsSection } from "./SkillsSection.tsx";
import {
	PictureSourcesSection,
	SoundSourcesSection,
} from "./SoundSourcesSection.tsx";

const Providers = () => (
	<>
		<ModelConnectionsSection />
		<PiModelsSection />
		<SettingCard
			title="만들기와 분석 모델"
			description="음성, 이미지, 음악을 만들고 레퍼런스를 분석할 때 쓰는 모델입니다."
		>
			<ProviderBrowser configure />
		</SettingCard>
	</>
);
const Skills = () => <SkillsSection skillName={useSettingsItem("skills")} />;
const ApiKeys = () => <ApiKeysSection keyName={useSettingsItem("keys")} />;

/** The icon and the body of each section, and the line under its title when the name alone does not say enough. */
const SECTIONS: Record<
	SettingsSection,
	readonly [
		icon: (p: { size?: number }) => ReactNode,
		body: () => ReactNode,
		lead?: string,
	]
> = {
	appearance: [DisplayIcon, AppearanceSection],
	shortcuts: [KeyboardIcon, ShortcutsSection],
	phone: [PhoneIcon, PhoneSection],
	providers: [PlugIcon, Providers],
	agents: [
		TerminalIcon,
		ExternalAgentsSection,
		"Claude Code, Codex 같은 에이전트가 자기 계정과 모델로 Fishcut을 쓰게 합니다.",
	],
	keys: [
		KeyIcon,
		ApiKeys,
		"음성, 이미지, 검색 서비스의 키입니다. 이 맥의 키체인에만 저장하고 다시 보여 주지 않습니다.",
	],
	skills: [SkillIcon, Skills],
	sounds: [AudioIcon, SoundSourcesSection],
	pictures: [MediaIcon, PictureSourcesSection],
	publishing: [UploadIcon, PublishingSection],
	about: [InfoIcon, AboutSection],
};

/** The settings screen (#2110): it covers the whole window, and its 돌아가기 returns to the screen it was opened from. */
export function Settings() {
	const section = settingsOf(useWorkspaceHash());
	return section && <SettingsView section={section} />;
}
function SettingsView({ section: requested }: { section: SettingsSection }) {
	const local = canManagePhones(location);
	const sections = SETTINGS_SECTIONS.filter(
		(s) =>
			((s.id !== "phone" && s.id !== "agents") || local) &&
			(s.id !== "skills" || canViewSkills()),
	);
	const section = sections.some((s) => s.id === requested)
		? requested
		: "appearance";
	const view = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLElement>(null);
	const groupId = useId();
	const [query, setQuery] = useState("");
	const found = findSettings(sections, query);
	// the screen is mounted when it opens: the first stop is 돌아가기, ahead of the section list
	useEffect(() => {
		view.current
			?.querySelector<HTMLElement>("[data-autofocus]")
			?.focus({ preventScroll: true });
	}, []);
	const current = sections.find((s) => s.id === section);
	const [, Body, lead] = SECTIONS[section];
	const focusSection = (id: SettingsSection) =>
		list.current?.querySelector<HTMLElement>(`[data-section="${id}"]`)?.focus();
	// Up and Down walk the section list, as a Mac settings sidebar does
	const onNavKey = (e: KeyboardEvent<HTMLElement>) => {
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
		e.preventDefault();
		const at = found.findIndex((s) => s.id === section);
		const next =
			e.key === "ArrowDown"
				? found[(at + 1) % found.length]
				: found.at(at < 0 ? -1 : at - 1);
		if (!next) return;
		showSettingsSection(next.id);
		focusSection(next.id);
	};
	// Down from the field goes into what it found; Enter opens the first of them
	const onFindKey = (e: KeyboardEvent<HTMLInputElement>) => {
		const first = found[0];
		if (!first || e.nativeEvent.isComposing) return;
		if (e.key !== "ArrowDown" && e.key !== "Enter") return;
		e.preventDefault();
		if (e.key === "Enter") showSettingsSection(first.id);
		focusSection(first.id);
	};
	return (
		<div className="settings-view" data-testid="settings-view" ref={view}>
			<header className="settings-topbar">
				<Button
					variant="ghost"
					data-autofocus
					data-testid="settings-back"
					icon={<BackIcon size={14} />}
					onClick={closeSettings}
				>
					돌아가기
				</Button>
				<Select
					className="settings-mobile-nav"
					aria-label="설정 구역"
					value={section}
					data-testid="settings-section-picker"
					onPick={showSettingsSection}
					options={sections.map((s) => [s.id, s.label])}
				/>
			</header>
			<div className="settings-side">
				<label className="settings-find">
					<SearchIcon />
					<input
						type="search"
						aria-label="설정 찾기"
						placeholder="설정 찾기"
						data-testid="settings-find"
						value={query}
						onChange={(e) => setQuery(e.currentTarget.value)}
						onKeyDown={onFindKey}
					/>
				</label>
				<nav
					className="settings-nav"
					aria-label="설정 구역"
					ref={list}
					onKeyDown={onNavKey}
				>
					{SETTINGS_GROUPS.map((group) => {
						const items = found.filter((s) => s.group === group.id);
						if (!items.length) return null;
						return (
							<div key={group.id}>
								<div
									className="settings-nav-group"
									id={`${groupId}-${group.id}`}
								>
									{group.label}
								</div>
								<ul aria-labelledby={`${groupId}-${group.id}`}>
									{items.map((s) => {
										const [Icon] = SECTIONS[s.id];
										return (
											<li key={s.id}>
												<button
													type="button"
													aria-current={s.id === section ? "true" : undefined}
													data-section={s.id}
													onClick={() => showSettingsSection(s.id)}
													data-testid={`settings-section-${s.id}`}
												>
													<Icon size={15} />
													<span>{s.label}</span>
												</button>
											</li>
										);
									})}
								</ul>
							</div>
						);
					})}
					{found.length ? null : (
						<p className="settings-nav-empty" role="status">
							맞는 설정이 없습니다
						</p>
					)}
				</nav>
			</div>
			<section
				className="settings-content"
				aria-label={current?.label}
				data-testid="settings-content"
				data-section={section}
			>
				<div className="settings-drag" />
				<div className="settings-column">
					<header className="settings-head">
						<h2>{current?.label}</h2>
						{lead ? <p>{lead}</p> : null}
					</header>
					<SettingsSectionTitle value={current?.label}>
						<Body />
					</SettingsSectionTitle>
				</div>
			</section>
		</div>
	);
}
