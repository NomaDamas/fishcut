import type { ComponentProps } from "react";

/** A hidden file input that another control opens through `ref`. It is emptied when `onFiles` is through, so the same file can be picked again. */
export function FileInput({
	onFiles,
	...rest
}: Omit<ComponentProps<"input">, "type" | "hidden" | "onChange"> & {
	onFiles(files: FileList | null): Promise<unknown>;
}) {
	return (
		<input
			{...rest}
			type="file"
			hidden
			onChange={(e) => {
				const input = e.currentTarget;
				void onFiles(input.files).finally(() => {
					input.value = "";
				});
			}}
		/>
	);
}
