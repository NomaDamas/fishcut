// Why the AI 작업실 is not there on the remote address, and what to do on the Mac (#2155).
import type { RemoteAiAccess } from "../model/use-remote-ai-access.ts";

export function accessNotice(access: RemoteAiAccess): {
	heading: string;
	text: string;
} {
	const device = access.deviceName ? `"${access.deviceName}"` : "이 기기";
	switch (access.state) {
		case "device_off":
			return {
				heading: "이 기기에서는 AI 작업실이 꺼져 있습니다",
				text: `Mac의 Fishcut 설정의 "휴대폰 연결"에서 ${device}의 AI 작업실을 허용하세요. 허용하면 이 화면이 바로 바뀝니다. 모델 사용 요금이 발생할 수 있습니다.`,
			};
		case "login_mismatch":
			return {
				heading: "다른 tailnet 로그인의 기기입니다",
				text: "AI 작업실은 이 Mac과 같은 tailnet 로그인의 기기에서만 쓸 수 있습니다.",
			};
		case "no_identity":
			return {
				heading: "이 주소에서는 AI 작업실을 쓸 수 없습니다",
				text: "같은 tailnet에 연결된 기기에서 Tailscale 주소로 여세요.",
			};
		case "unverified":
			return {
				heading: "이 기기를 확인하지 못했습니다",
				text: "Mac에서 Tailscale이 켜져 있고 이 기기가 같은 tailnet에 있는지 확인한 뒤 다시 확인하세요.",
			};
		case "unreachable":
			return {
				heading: "Fishcut에 연결하지 못했습니다",
				text: "Mac의 Fishcut이 켜져 있는지 확인한 뒤 다시 확인하세요.",
			};
		default:
			return { heading: "", text: "" };
	}
}
