import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { Button } from "@/shared/ui";
import { SettingCard, SettingRow } from "./SettingRow.tsx";

/** The workspace's phone connection (#2166: the screen has no one-project sharing; the CLI's `phone pair --project` does).
 * It is plain HTTP on the LAN, so the screen hands out its QR only where there is no encrypted address (#2282): without
 * `issue` the card is the list of phones already connected, for as long as there is one to disconnect. */
export function PhonePairingControls({ issue }: { issue: boolean }) {
	const [devices, setDevices] = useState<
		Awaited<ReturnType<typeof daemon.listPhones>>["devices"] | null
	>(null);
	const [link, setLink] = useState<{ url: string; expires_at: string } | null>(
		null,
	);
	const { busy, error, run: change } = useWork();
	const expiresAt = link?.expires_at;
	const [expired, setExpired] = useState(false);
	const [listError, setListError] = useState("");
	useEffect(() => {
		if (busy) return;
		let active = true;
		let timer: ReturnType<typeof setTimeout>;

		async function read() {
			try {
				const result = await daemon.listPhones();
				if (active) {
					setDevices(result.devices);
					if (expiresAt && result.pending_expires_at !== expiresAt) {
						setLink(null);
						setExpired(true);
					}
					setListError("");
				}
			} catch (e) {
				if (active) {
					setDevices(null);
					setListError(errorMessage(e));
				}
			}
			if (active) timer = setTimeout(read, 4000);
		}
		void read();
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [busy, expiresAt]);
	useEffect(() => {
		if (!link) return;
		const timer = setTimeout(
			() => {
				setExpired(true);
				setLink(null);
			},
			Math.max(0, Date.parse(link.expires_at) - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [link]);
	async function setAiAccess(id: string, enabled: boolean) {
		await daemon.setWorkspacePhoneAi(id, enabled);
		try {
			const result = await daemon.listPhones();
			setDevices(result.devices);
		} catch (e) {
			setDevices(null);
			throw e;
		}
	}
	if (!issue && !devices?.length && !error && !listError) return null;
	return (
		<SettingCard
			title={issue ? "같은 Wi-Fi에서 QR 연결" : "같은 Wi-Fi로 연결한 휴대폰"}
			description={
				issue
					? "Mac과 휴대폰을 신뢰하는 같은 Wi-Fi에 연결하세요. 이 연결은 암호화되지 않으므로(HTTP) 여럿이 쓰는 Wi-Fi에서는 아래의 Tailscale 주소를 사용하세요."
					: "이 휴대폰의 연결은 암호화되지 않습니다(HTTP). 연결을 해제하고 위의 QR 코드로 다시 여세요."
			}
			data-testid="workspace-phone-pairing"
		>
			{issue && (
				<SettingRow
					name="작업 공간 QR 코드"
					description="스캔한 휴대폰에서 Mac에 열려 있는 모든 프로젝트를 보고 편집합니다."
				>
					<Button
						disabled={busy}
						onClick={() =>
							void change(async () => {
								setLink(await daemon.createPhoneLink());
								setExpired(false);
							})
						}
					>
						{link ? "새 QR 코드 발급" : "QR 코드 발급"}
					</Button>
				</SettingRow>
			)}
			{link ? (
				<div className="setting-qr">
					<QRCodeSVG
						value={link.url}
						size={168}
						marginSize={4}
						title="작업 공간을 여는 QR 코드"
					/>
					<p>
						휴대폰 카메라로 스캔한 뒤 연결하세요. 이 코드는 한 번 연결하면
						만료되며, 사용하지 않아도{" "}
						{new Date(link.expires_at).toLocaleTimeString()}에 만료됩니다.
					</p>
				</div>
			) : expired ? (
				<p className="setting-line" role="status">
					이 QR 코드는 더 이상 사용할 수 없습니다. 새 코드를 발급하세요.
				</p>
			) : null}
			{devices?.map((device) => (
				<SettingRow key={device.id} name={device.name}>
					<label className="check">
						<input
							type="checkbox"
							aria-label={`${device.name} AI 작업실 허용`}
							checked={device.ai_enabled === true}
							disabled={busy}
							onChange={(event) => {
								const enabled = event.currentTarget.checked;
								void change(() => setAiAccess(device.id, enabled));
							}}
						/>
						AI 작업실 허용
					</label>
					<Button
						variant="ghost"
						disabled={busy}
						onClick={() =>
							void change(async () => {
								await daemon.revokePhone(device.id);
							})
						}
					>
						연결 해제
					</Button>
				</SettingRow>
			))}
			{devices?.length === 0 && (
				<p className="setting-line">연결된 휴대폰이 없습니다.</p>
			)}
			{issue && !!devices?.length && (
				<p className="setting-line">
					새로 연결한 휴대폰은 처음부터 AI 작업실이 켜져 있어 Mac에 연결된
					모델에 요청을 보낼 수 있습니다. 모델 사용 요금이 발생할 수 있습니다.
				</p>
			)}
			{(error || listError) && (
				<p className="setting-line warn" role="alert">
					{error || listError}
				</p>
			)}
		</SettingCard>
	);
}
