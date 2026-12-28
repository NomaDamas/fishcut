// The settings on a phone (#2520): the theme of its own screen and, on a device the Mac allowed, the model the AI 작업실 begins
// with (#2715). Keys, channels and paired phones are the Mac's, and its daemon refuses them on the remote address, so the
// page says where they are instead of showing their sections.
import { useId } from "react";
import {
	closeSettings,
	setThemePreference,
	settingsOf,
	themeStore,
	useStore,
	useWorkspaceHash,
} from "@/shared/lib";
import {
	BackIcon,
	CheckIcon,
	ChevronDownIcon,
	PhoneBar,
	PhoneIconButton,
	PhoneNote,
	PhoneRow,
	PhoneScreen,
	PhoneWindow,
} from "@/shared/ui";
import { AboutSection } from "./AboutSection.tsx";
import { THEMES } from "./AppearanceSection.tsx";
import { PhoneModelDefaults } from "./PhoneModelDefaults.tsx";
import s from "./PhoneSettings.module.css";

/** `ai`: this device may use the AI 작업실. */
export function PhoneSettings({ ai }: { ai: boolean }) {
	const section = settingsOf(useWorkspaceHash());
	const { preference } = useStore(themeStore);
	const heading = useId();
	if (!section) return null;
	return (
		<PhoneWindow>
			<PhoneScreen enter="forward" data-testid="settings-view">
				<PhoneBar
					lead={
						<PhoneIconButton
							label="뒤로"
							data-testid="settings-back"
							onClick={closeSettings}
						>
							<BackIcon />
						</PhoneIconButton>
					}
					title="설정"
				/>
				<div className={s.scroll}>
					<fieldset aria-labelledby={heading} className={s.group}>
						<h2 id={heading}>화면 테마</h2>
						{THEMES.map(([value, label]) => (
							<PhoneRow
								key={value}
								aria-pressed={preference === value}
								end={preference === value ? <CheckIcon size={18} /> : undefined}
								onClick={() => setThemePreference(value)}
							>
								{label}
							</PhoneRow>
						))}
					</fieldset>
					{ai && <PhoneModelDefaults />}
					<PhoneNote>
						<p>
							API 키, {ai ? "" : "기본 모델, "}게시 채널, 휴대폰 연결은 Mac의
							Fishcut 설정에서 바꿉니다.
						</p>
					</PhoneNote>
					<details className={s.about} open={section === "about"}>
						<summary>
							정보와 개인정보
							<ChevronDownIcon size={18} />
						</summary>
						<AboutSection />
					</details>
				</div>
			</PhoneScreen>
		</PhoneWindow>
	);
}
