import type { VideoDocument } from "@fishcut/core/document";
import { useEffect, useState } from "react";
import type { DocumentEditor } from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { daemon, runJob } from "@/shared/api";
import { errorMessage, onThisMac } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, ImageStylePicker, LoaderIcon } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import {
	AGENT_IMAGES,
	type AgentImageKey,
	agentImageScene,
	imageStyleParams,
} from "../lib/generation.ts";
import { useImageStyles } from "../lib/useImageStyles.ts";
import { useInsert } from "../lib/useInsert.ts";

type Props = {
	/** Which agent CLI draws (lib/generation.ts AGENT_IMAGES). */
	agent: AgentImageKey;
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	playback: Playback;
	selection: Selection;
	onSwitchToProvider(): void;
};

const ASPECTS = [
	["9:16", "세로 9:16"],
	["1:1", "정사각형 1:1"],
	["16:9", "가로 16:9"],
] as const;

/**
 * An agent image (Codex #1616, Grok #1929): the daemon runs the person's own agent CLI as the `image.generate` job with
 * the agent's model, in the web editor and in the desktop app alike. The result is a media-bin asset with its 출처
 * 기록; only the explicit insert button changes the timeline. The test ids are `generation-image-<agent key>-...`.
 */
export function AgentImagePanel({
	agent: agentKey,
	projectId,
	doc,
	editor,
	playback,
	selection,
	onSwitchToProvider,
}: Props) {
	const agent = AGENT_IMAGES[agentKey];
	const id = `generation-image-${agent.key}`;
	const [prompt, setPrompt] = useState("");
	const [aspect, setAspect] = useState<(typeof ASPECTS)[number][0]>("9:16");
	const [transparent, setTransparent] = useState(false);
	const { busy, error, run } = useWork();
	const [assetId, setAssetId] = useState<string | null>(null);
	const [name, setName] = useState<string>(agent.label);
	const { inserting, insert } = useInsert({ doc, editor, playback, selection });
	// undefined while the daemon is asked, null when the agent can run here; a string is why it cannot
	const [unavailable, setUnavailable] = useState<string | null>();
	const { styles, styleId, setStyleId } = useImageStyles();
	const locked = unavailable !== null || busy;
	const asset = assetId
		? doc.assets.find((candidate) => candidate.id === assetId)
		: undefined;

	useEffect(() => {
		// the remote address starts no generation (the daemon refuses it there, #2093)
		if (!onThisMac(location)) {
			setUnavailable(
				"원격 주소에서는 생성하지 않습니다. Mac의 Fishcut에서 만드세요.",
			);
			return;
		}
		return whileLive(
			daemon.ensureProvider(agent.provider),
			(row) => {
				const model = row.models.find((m) => m.id === agent.model);
				setUnavailable(
					row.tools === "available" && model?.availability === "installed"
						? null
						: (model?.reason ?? agent.missing),
				);
			},
			(reason) => setUnavailable(errorMessage(reason)),
		);
	}, [agent]);

	const generate = async () => {
		if (locked || !prompt.trim()) return;
		await run(async () => {
			setAssetId(null);
			const job = await runJob(
				projectId,
				"image.generate",
				{
					model: agent.model,
					name: name.trim() || agent.label,
					prompt: agentImageScene({ scene: prompt, aspect, transparent }),
					...imageStyleParams(styleId),
				},
				() => {},
			);
			const id = job.result?.asset_id;
			if (typeof id !== "string")
				throw new Error("생성 결과의 에셋을 찾을 수 없습니다");
			setAssetId(id);
		});
	};

	return (
		<section
			className="generation-panel agent-image-panel"
			data-testid={id}
			aria-label={agent.label}
		>
			<div className="generation-heading">
				<b>{agent.label}</b>
				<button
					type="button"
					className="chrome-button"
					onClick={onSwitchToProvider}
				>
					공급자 이미지
				</button>
			</div>
			<div className="generation-scroll">
				{unavailable ? (
					<p className="generation-status" role="status">
						{agent.label}를 쓸 수 없습니다: {unavailable}
					</p>
				) : null}
				<div className="generation-fields">
					<p className="dim">{agent.usage}</p>
					<label className="step-field generation-text">
						<span>프롬프트</span>
						<textarea
							data-testid={`${id}-prompt`}
							rows={6}
							maxLength={1800}
							value={prompt}
							disabled={locked}
							placeholder="만들고 싶은 장면을 설명하세요"
							onChange={(event) => setPrompt(event.currentTarget.value)}
						/>
					</label>
					<div className="step-field">
						<span>그림체</span>
						<ImageStylePicker
							styles={styles}
							value={styleId}
							onChange={setStyleId}
							disabled={locked}
							testId={`${id}-style`}
						/>
					</div>
					<Select<typeof aspect>
						labelClass="step-field"
						label={<span>화면 비율</span>}
						value={aspect}
						disabled={locked}
						onPick={setAspect}
						options={ASPECTS}
					/>
					{agent.transparent ? (
						<label className="generation-paid">
							<input
								type="checkbox"
								checked={transparent}
								disabled={locked}
								onChange={(event) =>
									setTransparent(event.currentTarget.checked)
								}
							/>
							투명 배경 요청
						</label>
					) : null}
					<label className="step-field">
						<span>보관함 이름</span>
						<input
							className="insp-input"
							value={name}
							disabled={locked}
							maxLength={100}
							onChange={(event) => setName(event.currentTarget.value)}
						/>
					</label>
				</div>
				{error ? (
					<p className="warn" role="alert" data-testid={`${id}-error`}>
						{error}
					</p>
				) : null}
				{busy ? (
					<p className="generation-status" role="status">
						<LoaderIcon spinning /> {agent.busy}
					</p>
				) : null}
				{asset ? (
					<div className="generation-result" data-testid={`${id}-result`}>
						<b>{asset.name ?? agent.label}</b>
						<img
							src={daemon.mediaUrl(projectId, asset.id)}
							alt={asset.name ?? agent.label}
						/>
					</div>
				) : null}
			</div>
			<div className="generation-footer">
				{asset ? (
					<Button
						variant="primary"
						className="generation-insert"
						disabled={inserting}
						onClick={() => void insert(asset.id, `${agent.label} 넣기`)}
						data-testid={`${id}-insert`}
					>
						타임라인에 추가
					</Button>
				) : null}
				<Button
					variant={asset ? "default" : "primary"}
					disabled={locked || !prompt.trim()}
					onClick={() => void generate()}
					data-testid={`${id}-start`}
					icon={busy ? <LoaderIcon spinning /> : undefined}
				>
					{busy ? "생성 중" : asset ? "다시 생성" : agent.start}
				</Button>
			</div>
		</section>
	);
}
