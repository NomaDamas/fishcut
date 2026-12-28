// The API 키 section of the settings (glossary API 키, 연결 확인): one row per service key that is registered, then 키 등록,
// whose menu holds the services of api-keys.json that have none (#2589). The app secrets of 내 앱 클라이언트 (keys checked
// only by a sign-in) are not here: they belong to the 게시 section's 고급 설정 (#1126).
import type { KeyRow } from "@fishcut/core/providers";
import { daemon } from "@/shared/api";
import { settingsItem, showSettingsSection } from "@/shared/lib";
import { Button, LoaderIcon } from "@/shared/ui";
import { badgeOf, KeyDialog, KeyList, KeysError, useKeys } from "./KeyList.tsx";
import { AddRow, SettingCard } from "./SettingRow.tsx";

export { badgeOf };

/** A service's key (not an app secret of 내 앱 클라이언트, which only a sign-in checks). */
export const isServiceKey = (k: KeyRow): boolean => k.check.kind !== "sign_in";

/** `keyName` is the key a 키 없음 줄 sent the person here for: its dialog opens with the section. */
export function ApiKeysSection({ keyName }: { keyName?: string }) {
	const keys = useKeys(keyName);
	const service = (keys.rows ?? []).filter(isServiceKey);
	const present = service.filter((k) => k.present);
	const missing = service.filter((k) => !k.present);
	const checkable = present.some((k) => k.check.kind === "http");
	return (
		<div data-testid="api-keys">
			<KeysError keys={keys} testId="api-keys-error" />
			{keys.rows ? (
				<SettingCard
					{...(present.length
						? { title: `등록한 키 ${present.length}개` }
						: {})}
					action={
						checkable ? (
							<Button
								onClick={() => void keys.run("*", () => daemon.checkKeys())}
								disabled={keys.busy !== null}
								icon={keys.busy === "*" ? <LoaderIcon spinning /> : undefined}
								title="등록한 키마다 무료 호출 한 번으로 확인합니다"
								data-testid="api-keys-check-all"
							>
								{keys.busy === "*" ? "확인 중..." : "모두 확인"}
							</Button>
						) : null
					}
				>
					<KeyList keys={keys} only={(k) => k.present && isServiceKey(k)} />
					{missing.length ? (
						<AddRow
							menuLabel="키를 등록할 서비스"
							disabled={keys.busy !== null}
							data-testid="api-keys-add"
							entries={missing.map((k) => ({
								kind: "item",
								id: k.name,
								label: k.label,
								hint: k.use.ko,
							}))}
							onPick={(name) => keys.show(name, "set")}
						>
							키 등록
						</AddRow>
					) : null}
				</SettingCard>
			) : null}
			<KeyDialog
				keys={{
					...keys,
					close: () => {
						keys.close();
						// the address no longer names the key whose dialog was open. A save can end after the person has left:
						// then the address is about something else, and naming this section would open the settings again
						if (keyName && settingsItem(location.hash, "keys") === keyName)
							showSettingsSection("keys");
					},
				}}
			/>
		</div>
	);
}
