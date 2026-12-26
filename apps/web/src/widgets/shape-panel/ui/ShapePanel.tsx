// The 도형 tool (glossary 도형): its card puts a 도형 at the playhead on the 도형 track (addShape). 워터마크 are put on
// a selected 도형 from the inspector, not here.
import { RectangleIcon } from "@/shared/ui";

export function ShapePanel({ onAdd }: { onAdd(): void }) {
	return (
		<section
			className="studio-layers shape-panel"
			aria-label="도형 더하기"
			data-testid="shape-panel"
		>
			<ul className="text-cards">
				<li>
					<button
						type="button"
						className="text-card"
						data-testid="add-shape"
						title="사각형: 눌러서 재생 헤드에 넣기"
						onClick={onAdd}
					>
						<span className="text-card-face">
							<RectangleIcon />
							사각형
						</span>
					</button>
				</li>
			</ul>
		</section>
	);
}
