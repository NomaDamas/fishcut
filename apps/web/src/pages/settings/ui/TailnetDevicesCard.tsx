// The Mac's list of tailnet devices that opened the remote address, each with the switch of its AI 작업실 (#2155). Only
// devices with this Mac's own tailnet login appear (the daemon records no others), every device starts on (#2249), and a
// device cannot turn itself on: the daemon answers this list only to the Mac's own window.
import { useEffect, useState } from "react";
import { daemon, type TailnetDeviceRow } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { SettingCard, SettingRow } from "./SettingRow.tsx";

const REFRESH_MS = 4000;

function seenAt(value: string): string {
	const at = new Date(value);
	return Number.isNaN(at.getTime()) ? "" : at.toLocaleString("ko-KR");
}

export function TailnetDevicesCard() {
	const [devices, setDevices] = useState<TailnetDeviceRow[] | null>(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (busy) return;
		let active = true;
		let timer: ReturnType<typeof setTimeout>;
		async function read() {
			try {
				const result = await daemon.tailnetDevices();
				if (active) {
					setDevices(result.devices);
					setError("");
				}
			} catch (e) {
				if (active) {
					setDevices(null);
					setError(errorMessage(e));
				}
			}
			if (active) timer = setTimeout(read, REFRESH_MS);
		}
		void read();
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [busy]);
	async function setAi(id: string, enabled: boolean) {
		setError("");
		setBusy(true);
		try {
			await daemon.setTailnetDeviceAi(id, enabled);
		} catch (e) {
			setError(errorMessage(e));
		}
		try {
			setDevices((await daemon.tailnetDevices()).devices);
		} catch (e) {
			setDevices(null);
			setError(errorMessage(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<SettingCard
			title="tailnet 기기"
			description="Tailscale 주소를 연 기기 중 이 Mac과 같은 tailnet 로그인의 기기만 나타납니다. 처음부터 AI 작업실이 켜져 있어 Mac에 연결된 모델에 요청을 보낼 수 있고, 모델 사용 요금이 발생할 수 있습니다. 끄면 그 기기에서 진행 중인 응답도 멈춥니다."
			data-testid="tailnet-devices"
		>
			{devices?.map((device) => (
				<SettingRow
					key={device.id}
					name={device.name}
					description={
						seenAt(device.last_seen)
							? `마지막 접속 ${seenAt(device.last_seen)}`
							: undefined
					}
					data-testid="tailnet-device"
				>
					<label className="check">
						<input
							type="checkbox"
							aria-label={`${device.name} AI 작업실 허용`}
							checked={device.ai_enabled}
							disabled={busy}
							onChange={(event) =>
								void setAi(device.id, event.currentTarget.checked)
							}
						/>
						AI 작업실 허용
					</label>
				</SettingRow>
			))}
			{devices?.length === 0 && (
				<p className="setting-line">
					아직 이 주소를 연 기기가 없습니다. 같은 tailnet의 기기에서 위 주소를
					열면 여기에 나타납니다.
				</p>
			)}
			{error && (
				<p className="setting-line warn" role="alert">
					{error}
				</p>
			)}
		</SettingCard>
	);
}
