// Isolated renderer fixture: real settings and task components, mocked HTTP boundary in the browser test.

import { useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceShell } from "../src/app/WorkspaceShell.tsx";
import { useVoicePresets } from "../src/features/channel-voice/index.ts";
import { Settings } from "../src/pages/settings/index.ts";
import {
	type VoiceChoice,
	VoiceSettings,
	voiceOptions,
} from "../src/widgets/short-steps/ui/VoiceSettings.tsx";

function Fixture() {
	const [choice, setChoice] = useState<VoiceChoice>({
		model: "",
		voice: "",
		alignModel: "",
	});
	const presets = useVoicePresets();
	return (
		<WorkspaceShell settings={<Settings />}>
			<div className="short-steps" style={{ width: 380, height: 750 }}>
				<div className="short-steps-body">
					<VoiceSettings
						models={[]}
						error={null}
						language="en"
						value={choice}
						presets={presets}
						onChange={setChoice}
					/>
				</div>
			</div>
			<output data-testid="job-choice">
				{JSON.stringify(voiceOptions([], "en", choice))}
			</output>
		</WorkspaceShell>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
