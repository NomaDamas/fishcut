import {
	setThemePreference,
	type ThemePreference,
	themeStore,
	useStore,
} from "@/shared/lib";
import { Select } from "@/shared/ui/Select.tsx";
import { SettingCard, SettingRow } from "./SettingRow.tsx";

export const THEMES: [ThemePreference, string][] = [
	["system", "시스템 설정 따름"],
	["light", "밝은 화면"],
	["dark", "어두운 화면"],
];

export function AppearanceSection() {
	const { preference } = useStore(themeStore);
	return (
		<SettingCard title="화면" data-testid="settings-appearance">
			<SettingRow
				name="화면 테마"
				description="밝은 화면, 어두운 화면, 또는 맥의 설정을 따릅니다"
			>
				<Select
					aria-label="화면 테마"
					data-testid="theme-select"
					value={preference}
					onPick={setThemePreference}
					options={THEMES}
				/>
			</SettingRow>
		</SettingCard>
	);
}
