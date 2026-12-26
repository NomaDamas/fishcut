import type { ProviderDiscoveryService } from "./provider-discovery.ts";
export async function providerRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<Record<string, unknown>>,
	service: ProviderDiscoveryService,
): Promise<Record<string, unknown> | undefined> {
	if (parts[0] !== "api" || parts[1] !== "providers") return undefined;
	if (method === "GET" && parts.length === 2)
		return { providers: service.list() };
	const id = parts[2] ? decodeURIComponent(parts[2]) : undefined;
	if (!id) return undefined;
	if (method === "GET" && parts.length === 3)
		return { provider: await service.ensure(id) };
	if (method === "POST" && parts.length === 4 && parts[3] === "refresh")
		return { provider: await service.refresh(id) };
	if (method === "PUT" && parts.length === 4 && parts[3] === "config") {
		const b = await body();
		return { provider: service.configure(id, b.model_paths) };
	}
	if (
		method === "POST" &&
		parts.length === 5 &&
		parts[3] === "models" &&
		parts[4] === "select"
	) {
		const b = await body();
		return { model: service.select(id, b.id, b.options) };
	}
	return undefined;
}
