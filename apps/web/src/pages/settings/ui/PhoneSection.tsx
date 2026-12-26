import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";
import { LoaderIcon } from "@/shared/ui";
import { PhonePairingControls } from "./PhonePairingControls.tsx";
import { SettingCard } from "./SettingRow.tsx";
import { TailnetDevicesCard } from "./TailnetDevicesCard.tsx";

export function workspaceUrl(value: string | null): string | null {
	if (!value) return null;
	try {
		const url = new URL(value);
		if (
			url.protocol !== "https:" ||
			url.username ||
			url.password ||
			url.pathname !== "/" ||
			url.search ||
			url.hash
		)
			return null;
		return `${url.origin}/`;
	} catch {
		return null;
	}
}

/** The QR opens the encrypted address when the workspace has one (#2282): it carries no key, since the daemon lets in only
 * this Mac's own tailnet login. The same-Wi-Fi QR (plain HTTP, a one-use key) is for a Mac without that address. */
export function PhoneSection() {
	const [workspace, setWorkspace] = useState<string | null | undefined>();
	const [error, setError] = useState("");
	useEffect(
		() =>
			whileLive(
				daemon.workspacePublicUrl(),
				(url) => setWorkspace(workspaceUrl(url)),
				(e) => setError(errorMessage(e)),
			),
		[],
	);
	return (
		<>
			{(workspace === null || error) && <PhonePairingControls issue />}
			<SettingCard
				title="Tailscale 주소로 연결"
				description="Mac과 휴대폰이 다른 네트워크에 있어도 암호화된 주소로 Fishcut을 엽니다."
			>
				{error ? (
					<p className="setting-line warn" role="alert">
						{error}
					</p>
				) : workspace === undefined ? (
					<p className="setting-line" role="status">
						<LoaderIcon spinning inline /> 작업 공간 주소를 확인하는 중…
					</p>
				) : workspace ? (
					<div className="setting-qr">
						<QRCodeSVG
							value={workspace}
							size={168}
							marginSize={4}
							title="Tailscale 주소를 여는 QR 코드"
						/>
						<div>
							<p>
								휴대폰에서 Tailscale을 켜고 Mac과 같은 tailnet에 연결한 뒤
								카메라로 스캔하면 Fishcut의 홈이 열립니다. 같은 코드를 여러 번
								쓸 수 있습니다.
							</p>
							<a
								href={workspace}
								target="_blank"
								rel="noreferrer"
								className="phone-workspace-link"
							>
								{workspace}
							</a>
						</div>
					</div>
				) : (
					<p className="setting-line" role="status">
						작업 공간 HTTPS 주소가 설정되지 않았습니다. Tailscale Serve를
						사용하려면 Fishcut 데몬의 <code>FISHCUT_PUBLIC_URL</code>에 해당
						HTTPS 주소를 설정하세요. 설정하면 여기에 QR 코드가 나옵니다.
					</p>
				)}
			</SettingCard>
			{workspace && <PhonePairingControls issue={false} />}
			<TailnetDevicesCard />
		</>
	);
}
