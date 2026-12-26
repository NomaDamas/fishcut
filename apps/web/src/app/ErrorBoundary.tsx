import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
	children: ReactNode;
}

interface State {
	error: Error | null;
}

/** Keeps a malformed daemon response or render-time bug from replacing the whole page with a blank window. */
export class ErrorBoundary extends Component<Props, State> {
	state: State = { error: null };

	#runtimeError = () => {
		this.setState({ error: new Error("an unexpected browser error occurred") });
	};

	static getDerivedStateFromError(error: Error): State {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo): void {
		console.error("Fishcut UI error", {
			error,
			componentStack: info.componentStack,
		});
	}

	componentDidMount(): void {
		window.addEventListener("error", this.#runtimeError);
		window.addEventListener("unhandledrejection", this.#runtimeError);
	}

	componentWillUnmount(): void {
		window.removeEventListener("error", this.#runtimeError);
		window.removeEventListener("unhandledrejection", this.#runtimeError);
	}

	render(): ReactNode {
		if (!this.state.error) return this.props.children;
		return (
			<main className="app-error" role="alert" data-testid="app-error">
				<h1>화면을 불러오지 못했습니다</h1>
				<p className="app-error-text">데몬을 다시 시작한 뒤 다시 시도하세요.</p>
				<button type="button" onClick={() => window.location.reload()}>
					다시 불러오기
				</button>
			</main>
		);
	}
}
