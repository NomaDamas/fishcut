import type { VideoChannel } from "@/shared/api";
import { openSettings } from "@/shared/lib/settings-nav.ts";
import { NoneIcon, ServiceTile, SettingsIcon } from "@/shared/ui";
import { OptionPicker } from "@/shared/ui/OptionPicker.tsx";

const NONE = "";
const SETTINGS = "@settings";

type Channel = Pick<VideoChannel, "id" | "platform" | "name">;

/** 올릴 채널 (glossary, #2290): the same list where the narration is made and where the video is published. */
export function ChannelPicker<C extends Channel>({
	channels,
	value,
	noteOf,
	none = false,
	busy,
	onPick,
	testId,
}: {
	channels: readonly C[];
	value: string | undefined;
	/** The line under a channel's name. */
	noteOf(channel: C): string;
	/** The video may go to none of them. */
	none?: boolean;
	busy?: boolean;
	onPick(channel: string | null): void;
	testId: string;
}) {
	const now = channels.find((c) => c.id === value);
	return (
		<OptionPicker
			label="올릴 채널"
			testId={testId}
			value={now?.id ?? NONE}
			current={now?.name ?? "정하지 않음"}
			icon={now ? <ServiceTile platform={now.platform} small /> : <NoneIcon />}
			busy={busy}
			popupData={{ "data-channel-list": "" }}
			valueData={(id) => ({ "data-channel": id })}
			options={[
				...channels.map((c) => ({
					value: c.id,
					name: c.name,
					note: noteOf(c),
					icon: <ServiceTile platform={c.platform} small named />,
				})),
				...(none
					? [
							{
								value: NONE,
								name: "정하지 않음",
								icon: <NoneIcon />,
								above: "",
							},
						]
					: []),
				{
					value: SETTINGS,
					name: "채널 연결과 기본 목소리",
					icon: <SettingsIcon />,
					...(none ? {} : { above: "" }),
				},
			]}
			onChange={(id) =>
				id === SETTINGS ? openSettings("publishing") : onPick(id || null)
			}
		/>
	);
}
