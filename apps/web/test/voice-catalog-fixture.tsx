import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { sampleDocument } from "../../../packages/core/test/fixtures/sample-document.ts";
import { useVoicePresets } from "../src/features/channel-voice/index.ts";
import { DocumentEditor } from "../src/features/edit/model/editor.ts";
import { Playback } from "../src/features/playback/index.ts";
import { Selection } from "../src/features/select-segment/index.ts";
import { daemon, type ModelSummary } from "../src/shared/api/daemon.ts";
import { useSettingsSection } from "../src/shared/lib/settings-nav.ts";
import { GenerationPanel } from "../src/widgets/generation/index.ts";
import {
	type VoiceChoice,
	VoiceSettings,
} from "../src/widgets/short-steps/ui/VoiceSettings.tsx";

function SettingsState() {
	const section = useSettingsSection();
	return <output data-testid="settings-state">{section}</output>;
}
function NarrationFixture() {
	const [models, setModels] = useState<ModelSummary[]>([]);
	const [choice, setChoice] = useState<VoiceChoice>({
		model: "elevenlabs-multilingual-v2",
		voice: "",
		alignModel: "",
	});
	const [ready, setReady] = useState(false);
	const presets = useVoicePresets();
	useEffect(() => {
		void daemon.models().then(setModels);
	}, []);
	return (
		<div className="studio-app" style={{ width: 380 }}>
			<VoiceSettings
				models={models}
				error={null}
				language="ko"
				value={choice}
				presets={presets}
				onChange={setChoice}
				onReady={setReady}
			/>
			<output data-testid="narration-choice">
				{JSON.stringify({ ...choice, ready })}
			</output>
		</div>
	);
}
const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		<>
			<SettingsState />
			<div
				className="studio-app"
				style={{ width: 380, height: 850, display: "flex" }}
			>
				{location.search.includes("narration") ? (
					<NarrationFixture />
				) : (
					<GenerationPanel
						kind="audio"
						projectId="fixture"
						doc={sampleDocument()}
						editor={new DocumentEditor("fixture")}
						playback={new Playback()}
						selection={new Selection()}
					/>
				)}
			</div>
		</>,
	);
