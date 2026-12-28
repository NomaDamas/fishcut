// Whether this page's device may use the AI 작업실 on the remote address (#2155). The daemon answers the dock's requests
// only for a tailnet device with the Mac's login that is not turned off in Fishcut on the Mac, so the page asks first
// (`GET /api/tailnet/device`) and draws the dock only on "allowed": until it knows it draws nothing that reads the daemon.
// While the dock is not allowed it asks again on a short timer and when the window comes back, so a device the person
// just turned on on the Mac opens without a reload; an allowed device asks on a longer timer, so a switch turned off on
// the Mac takes the dock away again.
import { useCallback, useEffect, useRef, useState } from "react";
import { daemon, type TailnetDeviceState } from "@/shared/api";

export type RemoteAiAccess = {
	/** `checking`: not answered yet. `unreachable`: the daemon did not answer. */
	state: TailnetDeviceState | "checking" | "unreachable";
	/** The name Tailscale shows for this device, known when the daemon recognised it. */
	deviceName: string | undefined;
	recheck(): void;
};

/**
 * Whether the dock must ask the daemon before it is drawn: the page is on the remote address and is not a paired
 * phone. A Wi-Fi phone (`workspacePhone`, #2091) also has a non-loopback address, but its own port answers the dock by
 * the phone's AI switch (`view.phoneAi`) and has no `/api/tailnet/device`.
 */
export function remoteAiGated(props: {
	remote?: boolean | undefined;
	workspacePhone?: boolean | undefined;
}): boolean {
	return props.remote === true && props.workspacePhone !== true;
}

const WAITING_MS = 4000;
const ALLOWED_MS = 15000;

/** `enabled` false: the page is not on the remote address (or the dock is closed): ask nothing, report allowed. */
export function useRemoteAiAccess(enabled: boolean): RemoteAiAccess {
	const [answer, setAnswer] = useState<Omit<RemoteAiAccess, "recheck">>({
		state: "checking",
		deviceName: undefined,
	});
	const [again, setAgain] = useState(0);
	// a dock that opens again knows nothing until it has asked again (the person may have turned the device off since)
	const [wasEnabled, setWasEnabled] = useState(enabled);
	if (enabled !== wasEnabled) {
		setWasEnabled(enabled);
		if (enabled) setAnswer({ state: "checking", deviceName: undefined });
	}
	const latest = useRef(answer.state);
	latest.current = answer.state;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `again` is the retry trigger: a new read when the person asks
	useEffect(() => {
		if (!enabled) return;
		const abort = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const read = async () => {
			try {
				const result = await daemon.tailnetDeviceState(abort.signal);
				if (abort.signal.aborted) return;
				setAnswer({ state: result.state, deviceName: result.device?.name });
				timer = setTimeout(
					read,
					result.state === "allowed" ? ALLOWED_MS : WAITING_MS,
				);
			} catch {
				if (abort.signal.aborted) return;
				// a daemon that did not answer keeps what the page knew while it was allowed, and says so otherwise
				if (latest.current !== "allowed")
					setAnswer({ state: "unreachable", deviceName: undefined });
				timer = setTimeout(read, WAITING_MS);
			}
		};
		void read();
		const onShow = () => {
			if (document.visibilityState === "hidden") return;
			clearTimeout(timer);
			void read();
		};
		document.addEventListener("visibilitychange", onShow);
		window.addEventListener("focus", onShow);
		return () => {
			abort.abort();
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", onShow);
			window.removeEventListener("focus", onShow);
		};
	}, [enabled, again]);
	const recheck = useCallback(() => setAgain((n) => n + 1), []);
	if (!enabled) return { state: "allowed", deviceName: undefined, recheck };
	return { ...answer, recheck };
}

/**
 * A page on the remote address tells the daemon it is there once, so the Mac lists the device even when the AI 작업실 is
 * closed (a narrow window starts with the drawer shut) and the person can turn it on before opening the dock. The
 * answer is not used here; the dock asks again when it opens.
 */
export function useRemoteDeviceSeen(remote: boolean): void {
	useEffect(() => {
		if (!remote) return;
		void daemon.tailnetDeviceState().catch(() => {});
	}, [remote]);
}
