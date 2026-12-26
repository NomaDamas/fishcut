// The rea-video choices of a 레퍼런스 분석 (#1220) on the 분석 작업면 (the only place an analysis runs since #2198): 곡 인식
// for any model; 폰트 식별 and 전체 분석 for the rea-video model only (they work on its 분석 묶음); the paid confirmation when
// either is chosen (`confirm_paid`, apps/server/README.md "레퍼런스 분석 작업"). The confirmation covers one run: starting
// the run consumes it (`consume`), and changing the model, the reference, 폰트 식별 or 전체 분석 clears it (apps/web/README.md
// "유료 생성 1회 확인"). Names, states and tooltips only (#1156).
import { CAPABILITIES } from "@fishcut/core/providers/capabilities";
import { REA_VIDEO_ID } from "@fishcut/core/providers/reference-ids";
import { type ReactNode, useEffect, useState } from "react";
import { daemon, type ModelSummary } from "@/shared/api";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Check } from "@/shared/ui/Check.tsx";

export interface ReaVideoOptions {
	/** The extra `reference.analyze` params the choices make (empty when nothing is chosen). */
	readonly params: { readonly [key: string]: string | boolean };
	/** The checkboxes, to place next to the model select. */
	readonly controls: ReactNode;
	/** Clears the paid confirmation; call when a run starts, after reading `params`. */
	readonly consume: () => void;
}

export function useReaVideoOptions(
	models: readonly ModelSummary[],
	model: string,
	referenceId: string | undefined,
): ReaVideoOptions {
	const [fontModels, setFontModels] = useState<ModelSummary[]>([]);
	const [music, setMusic] = useState(false);
	const [font, setFont] = useState(false);
	const [full, setFull] = useState(false);
	const [paid, setPaid] = useState(false);
	// another model or reference asks again (reset while rendering, React's pattern for state that follows a prop)
	const inputs = `${model}\n${referenceId ?? ""}`;
	const [shownInputs, setShownInputs] = useState(inputs);
	if (shownInputs !== inputs) {
		setShownInputs(inputs);
		setPaid(false);
	}
	const rea = models.find((m) => m.id === model)?.provider === REA_VIDEO_ID;
	// the 폰트 식별 models only once the rea-video model is chosen: each model listing reads the keychain synchronously in
	// the daemon, which stalls the preview's media requests, so nothing is listed before it is needed (the 분석 작업면
	// lists its analysis models when it first opens, never when the editor opens)
	useEffect(() => {
		if (!rea) return;
		return whileLive(
			daemon.models(CAPABILITIES.fontRecognition),
			setFontModels,
			() => setFontModels([]),
		);
	}, [rea]);
	const fontModel = fontModels[0];
	const fontReady =
		fontModel !== undefined && fontModel.state !== "key_missing";
	const paidAsked = rea && ((font && fontReady) || full);
	const params = {
		...(music ? { music_recognition: true } : {}),
		...(rea && font && fontReady ? { font_model: fontModel.id } : {}),
		...(rea && full ? { full_analysis: true } : {}),
		...(paidAsked && paid ? { confirm_paid: true } : {}),
	};
	const controls = (
		<>
			<Check
				title="Shazam"
				data-testid="analysis-music"
				checked={music}
				onCheck={setMusic}
			>
				<span>곡 인식</span>
			</Check>
			{rea ? (
				<>
					<Check
						title={
							fontModel
								? `${fontModel.label}: 글자가 보이는 프레임 한 장을 보냅니다`
								: undefined
						}
						data-testid="analysis-font"
						disabled={!fontReady}
						checked={font}
						onCheck={(on) => {
							setFont(on);
							setPaid(false);
						}}
					>
						<span>
							폰트 식별
							{fontModel?.state === "key_missing" ? " - 키 없음" : ""}
						</span>
					</Check>
					<Check
						title="VLM은 rea-video에 설정한 원격 모델로 컷 프레임과 소리가 든 영상을 보냅니다"
						data-testid="analysis-full"
						checked={full}
						onCheck={(on) => {
							setFull(on);
							setPaid(false);
						}}
					>
						<span>전체 분석</span>
					</Check>
					{paidAsked ? (
						<Check
							className="reference-check generation-paid"
							data-testid="analysis-confirm-paid"
							data-paid-confirm="true"
							checked={paid}
							onCheck={setPaid}
						>
							<span>유료 호출 확인</span>
						</Check>
					) : null}
				</>
			) : null}
		</>
	);
	return { params, controls, consume: () => setPaid(false) };
}
