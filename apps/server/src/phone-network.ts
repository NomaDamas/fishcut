import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

export interface PhoneNetwork {
	address: string;
	identity: string;
	netmask?: string;
}

export function privateIPv4(ip: string): boolean {
	if (!isIPv4(ip)) return false;
	const [a, b] = ip.split(".").map(Number);
	return (
		a === 10 ||
		(a === 172 && b !== undefined && b >= 16 && b <= 31) ||
		(a === 192 && b === 168)
	);
}

export function phonePeer(ip: string, network: PhoneNetwork): boolean {
	if (network.address === "127.0.0.1") return ip === network.address;
	if (!privateIPv4(ip) || !network.netmask) return false;
	const bytes = network.address.split(".").map(Number);
	const mask = network.netmask.split(".").map(Number);
	return ip
		.split(".")
		.every(
			(octet, i) => ((Number(octet) ^ (bytes[i] ?? 0)) & (mask[i] ?? 0)) === 0,
		);
}

export type ReadPhoneNetwork = () =>
	| PhoneNetwork
	| undefined
	| Promise<PhoneNetwork | undefined>;

function systemConfiguration(key: string): Promise<string> {
	return new Promise((resolve) => {
		const proc = execFile(
			"/usr/sbin/scutil",
			[],
			{ timeout: 1500 },
			(error, out) => resolve(error ? "" : out),
		);
		proc.stdin?.on("error", () => {});
		proc.stdin?.end(`show State:/Network/${key}\n`);
	});
}

// The network profile remains identifiable on macOS even when location access
// hides SSID/BSSID and the gateway has dropped out of the ARP cache.
export async function phoneNetwork(): Promise<PhoneNetwork | undefined> {
	if (process.platform !== "darwin") return;
	const config = await systemConfiguration("Global/IPv4");
	const iface = /PrimaryInterface : (en\d+)\s/.exec(config)?.[1];
	const router = /Router : ([\d.]+)\s/.exec(config)?.[1];
	if (!iface || !router || !privateIPv4(router)) return;
	const address = networkInterfaces()[iface]?.find(
		(n) => n.family === "IPv4" && !n.internal && privateIPv4(n.address),
	);
	if (!address) return;
	const wifi = await systemConfiguration(`Interface/${iface}/AirPort`);
	const profile = /ProfileID : ([a-f\d]{16,})\s/i.exec(wifi)?.[1];
	if (!profile) return;
	return {
		address: address.address,
		netmask: address.netmask,
		identity: createHash("sha256")
			.update([iface, address.netmask, router, profile].join("/"))
			.digest("hex"),
	};
}
