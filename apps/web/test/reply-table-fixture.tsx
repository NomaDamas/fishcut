import { createRoot } from "react-dom/client";
import { AssistantReply } from "../src/widgets/ai-dock/ui/AssistantReply.tsx";

const replies = {
	cuts: `| Photo | Cut at | Word |
| --- | --- | --- |
| Voyager model | 0.00 s | "This" (starts at 0 so the opening has no gap) |
| Jupiter Great Red Spot | 6.03 s | "Jupiter" |
| Voyager interstellar | 10.97 s | "photographed" |`,
	korean: `| 사진 | 시작 시각 | 맞춘 단어 |
| --- | --- | --- |
| 심우주 통신 안테나 | 2.10초 | 첫 장면이 비지 않도록 0초에서 시작 |
| 보이저 1호 발사 | 10.97초 | 발사했습니다 |`,
	unbroken: `| 파일 | 해시 |
| --- | --- |
| final.mp4 | 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 |`,
};

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		Object.entries(replies).map(([name, text]) => (
			<div key={name} data-reply={name}>
				<AssistantReply text={text} />
			</div>
		)),
	);
