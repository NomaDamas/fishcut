// In the prompt's place on a phone that may not use the AI 작업실 (#2155, #2091): why, and what to do on the Mac. The videos
// and their pictures work without it.
import { LoaderIcon, PhoneButton, thickGlass } from "@/shared/ui";
import { accessNotice } from "../lib/access-notice.ts";
import type { RemoteAiAccess } from "../model/use-remote-ai-access.ts";
import { useFootFloats } from "./PhoneComposer.tsx";
import s from "./PhoneLocked.module.css";

/** Glass over the home's videos, a card of the page where nothing goes on under it. */
const useSurface = () =>
	useFootFloats() ? `${s.locked} ${thickGlass}` : s.locked;

/** On the Tailscale address: the daemon's answer about this device. */
export function PhoneLocked({ access }: { access: RemoteAiAccess }) {
	const surface = useSurface();
	if (access.state === "checking")
		return (
			<p role="status" className={surface}>
				<LoaderIcon spinning inline size={12} /> AI 작업실 확인하는 중…
			</p>
		);
	const { heading, text } = accessNotice(access);
	return (
		<div role="status" className={surface} data-testid="ai-dock-locked">
			<h2>{heading}</h2>
			<p>{text}</p>
			{access.state !== "device_off" && (
				<PhoneButton onClick={access.recheck}>다시 확인</PhoneButton>
			)}
		</div>
	);
}

/** On a paired phone's port: the Mac turned this phone's AI 작업실 off. */
export function PhoneAiOff() {
	return (
		<p role="status" className={useSurface()} data-testid="mobile-ai-off">
			이 휴대폰에서는 AI 작업실이 꺼져 있습니다. Mac의 설정에서 이 휴대폰의 AI
			작업실 허용을 켜면 여기서 AI에게 편집을 맡길 수 있습니다.
		</p>
	);
}
