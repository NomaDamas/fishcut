// What the screen says at the start of a 새 판 it made from the picked video (#2658), with the way into its editor. It is
// the screen's sentence, not the model's.
import { Button } from "@/shared/ui";
import s from "./PickedCard.module.css";
import { Thumb } from "./Thumb.tsx";

export function MadeEdition({
	name,
	picture,
	reason,
	onOpen,
}: {
	name: string;
	/** The original video's. */
	picture?: string | undefined;
	/** Why the words said about the original could not be carried over. */
	reason?: string | undefined;
	onOpen(): void;
}) {
	return (
		<div className={s.made} data-testid="metrics-made">
			<p>
				원래 영상을 복사해 「{name}」을 만들었습니다. 바꿀 점을 말하거나
				편집기에서 직접 고치면 됩니다.
			</p>
			<div className={s.madeCard}>
				<Thumb className={s.picture} picture={picture} />
				<strong>{name}</strong>
				<Button data-testid="metrics-made-open" onClick={onOpen}>
					편집기에서 열기
				</Button>
			</div>
			{reason ? (
				<p className={s.reason} data-testid="metrics-made-reason">
					{reason}
				</p>
			) : null}
		</div>
	);
}
