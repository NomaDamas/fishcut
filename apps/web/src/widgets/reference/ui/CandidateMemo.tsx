// 후보의 내 메모 (#2198 X2): a reference downloaded from a 레퍼런스 후보 shows that candidate's 내 메모 at the top of the
// 분석 작업면. It reads the candidate itself each time (not the copy the 연결 노트 kept when it was attached), so a memo
// changed in 레퍼런스 찾기 shows here on the next open or when this window comes back to the front. The pointer is the
// reference's own `source_url`: its platform and video id are the candidate's id (`discoveryIdOfUrl`, the id
// `reference.download` records the 받은 자리 with), so nothing new is stored. A reference with no such candidate (a file,
// a link downloaded in the panel, a temporary candidate that expired) shows nothing: the daemon answers 404 once for it
// and it is not asked again until the 분석 작업면 opens again. The remote address does not ask (the route is not on its
// list).
import { discoveryIdOfUrl } from "@fishcut/core/discovery";
import type { Asset } from "@fishcut/core/document";
import { useEffect, useState } from "react";
import { DaemonError, daemon } from "@/shared/api";
import { onRemoteAddress } from "@/shared/lib";

export function CandidateMemo({ asset }: { asset: Asset }) {
	const id = onRemoteAddress(location)
		? undefined
		: discoveryIdOfUrl(asset.props.source_url);
	const [memo, setMemo] = useState<{ id: string; text: string } | null>(null);
	useEffect(() => {
		if (!id) return;
		let live = true;
		let missing = false;
		const read = () => {
			if (missing) return;
			daemon.discoverCandidate(id).then(
				(c) => {
					if (live) setMemo({ id, text: c.user_notes });
				},
				(e) => {
					if (e instanceof DaemonError && e.status === 404) missing = true;
					if (live) setMemo(null);
				},
			);
		};
		read();
		window.addEventListener("focus", read);
		return () => {
			live = false;
			window.removeEventListener("focus", read);
		};
	}, [id]);
	const text = memo && memo.id === id ? memo.text.trim() : "";
	if (!text) return null;
	return (
		<section
			className="reference-workspace-memo"
			data-testid="analysis-candidate-memo"
			data-candidate-id={id}
			title="레퍼런스 찾기에서 고치면 여기도 바뀝니다"
		>
			<h2>후보의 내 메모</h2>
			<p>{text}</p>
		</section>
	);
}
