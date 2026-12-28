// The app gear, keyboard shortcut and desktop menu all open the same settings screen.
import { openSettings } from "@/shared/lib";
import { SettingsIcon } from "./icons.tsx";

export function AppSettings() {
	return (
		<button
			type="button"
			className="chrome-button"
			aria-label="앱 설정"
			title="앱 설정 (⌘,)"
			data-testid="app-settings"
			onClick={() => openSettings()}
		>
			<SettingsIcon />
		</button>
	);
}
