// The 단축키 section of the settings dialog: one action per row, grouped (재생, 편집, 미리보기, 앱), each key its own cap.
import { SHORTCUT_GROUPS, SHORTCUTS } from "@/shared/lib";
import { SettingCard, SettingRow } from "./SettingRow.tsx";

export function ShortcutsSection() {
	return (
		<div className="shortcut-rows" data-testid="settings-shortcuts">
			{SHORTCUT_GROUPS.map((group) => (
				<SettingCard key={group} title={group}>
					{SHORTCUTS.filter((s) => s.group === group).map((s) => (
						<SettingRow key={`${s.does}-${s.keys.join()}`} name={s.does}>
							<span className="key-caps">
								{s.keys.map((k, i) => (
									<span key={k}>
										{i > 0 ? <span className="key-or">또는</span> : null}
										<kbd>{k}</kbd>
									</span>
								))}
							</span>
						</SettingRow>
					))}
				</SettingCard>
			))}
		</div>
	);
}
