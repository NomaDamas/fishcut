import { useState } from "react";
import { createRoot } from "react-dom/client";
import { VoicePicker } from "../src/shared/ui/VoicePicker.tsx";
import { AudioPreview } from "../src/widgets/generation/ui/AudioPreview.tsx";

function Fixture() {
	const [voice, setVoice] = useState("");
	const [disabled, setDisabled] = useState(false);
	const [src, setSrc] = useState("/tone.wav");
	const [show, setShow] = useState(true);
	const voices = Array.from({ length: 30 }, (_, i) => ({
		id: `voice-${i}`,
		label: `목소리 ${String(i).padStart(2, "0")}`,
	}));
	return (
		<div className="studio-app" style={{ width: 300, padding: 12 }}>
			<VoicePicker
				voices={voices}
				language="ko"
				value={voice}
				onChange={setVoice}
				disabled={disabled}
			/>
			<output data-testid="choice">{voice}</output>
			<button type="button" onClick={() => setDisabled((v) => !v)}>
				입력 잠그기
			</button>
			{show ? <AudioPreview src={src} /> : null}
			<button type="button" onClick={() => setSrc("/missing.wav")}>
				파일 바꾸기
			</button>
			<button type="button" onClick={() => setShow(false)}>
				미리듣기 닫기
			</button>
		</div>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
