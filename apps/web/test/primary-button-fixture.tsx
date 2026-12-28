// Mount a shared primary button under real editor selectors that also style generic buttons.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../src/shared/ui/Button.tsx";
import "../src/app/styles.css";

function Fixture() {
	const [disabled, setDisabled] = useState(false);
	return (
		<main className="studio-app">
			<label>
				<input
					type="checkbox"
					checked={disabled}
					onChange={(e) => setDisabled(e.currentTarget.checked)}
				/>
				Disable primary actions
			</label>
			{["timeline", "short-steps"].map((scope) => (
				<div key={scope} className={scope}>
					<Button variant="primary" disabled={disabled}>
						{scope}
					</Button>
				</div>
			))}
		</main>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
