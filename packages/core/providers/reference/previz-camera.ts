// The 프리비즈 pinhole camera: the same model CozyClay's shot camera keys use (`cameraKeys` with `pos`, `yaw`, `pitch`,
// `fovDeg`), so a point the reference shows at picture spot (u, v) is a ray from the camera, and a 3D point projects back
// to the spot the capture will show it at. yaw 0 looks down -Z and + turns toward -X; pitch + looks up; `fov_deg` is the
// vertical field of view; picture spots are 0..1, u right, v down, on a picture `aspect` (width / height) wide.
// The program side (stage3d/cozyclay/previz_job.py) carries the same few lines for the camera directives it resolves.
import type { Vec3 } from "./previz.ts";

export const sub = (a: Vec3, b: Vec3): Vec3 => [
	a[0] - b[0],
	a[1] - b[1],
	a[2] - b[2],
];
export const add = (a: Vec3, b: Vec3): Vec3 => [
	a[0] + b[0],
	a[1] + b[1],
	a[2] + b[2],
];
export const scale = (a: Vec3, k: number): Vec3 => [
	a[0] * k,
	a[1] * k,
	a[2] * k,
];
export const dot = (a: Vec3, b: Vec3) =>
	a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3) => Math.sqrt(dot(a, a));
export const unit = (a: Vec3): Vec3 => scale(a, 1 / (length(a) || 1));

export class PinholeCamera {
	readonly fwd: Vec3;
	readonly right: Vec3;
	readonly up: Vec3;
	/** tan of half the vertical field of view. */
	readonly t: number;

	constructor(
		readonly pos: Vec3,
		readonly yaw: number,
		readonly pitch: number,
		readonly fov_deg: number,
		readonly aspect: number,
	) {
		const cy = Math.cos(yaw);
		const sy = Math.sin(yaw);
		const cp = Math.cos(pitch);
		const sp = Math.sin(pitch);
		this.fwd = [-sy * cp, sp, -cy * cp];
		this.right = [cy, 0, -sy];
		this.up = cross(this.right, this.fwd);
		this.t = Math.tan((fov_deg * Math.PI) / 360);
	}

	static lookAt(pos: Vec3, target: Vec3, fov_deg: number, aspect: number) {
		const d = unit(sub(target, pos));
		return new PinholeCamera(
			pos,
			Math.atan2(-d[0], -d[2]),
			Math.asin(Math.max(-1, Math.min(1, d[1]))),
			fov_deg,
			aspect,
		);
	}

	/** Unit ray through picture spot (u, v). */
	ray(u: number, v: number): Vec3 {
		const x = (2 * u - 1) * this.t * this.aspect;
		const y = (1 - 2 * v) * this.t;
		return unit(add(add(this.fwd, scale(this.right, x)), scale(this.up, y)));
	}

	/** Where the ray of (u, v) meets the plane y = h; null when it never does (at or above the horizon for a plane below). */
	onPlaneY(u: number, v: number, h: number): Vec3 | null {
		const d = this.ray(u, v);
		if (Math.abs(d[1]) < 1e-6) return null;
		const s = (h - this.pos[1]) / d[1];
		return s > 0 ? add(this.pos, scale(d, s)) : null;
	}

	/** The point on the ray of (u, v) whose distance along the view axis is `depth`. */
	atDepth(u: number, v: number, depth: number): Vec3 {
		const d = this.ray(u, v);
		return add(this.pos, scale(d, depth / dot(d, this.fwd)));
	}

	/** Distance of a point along the view axis (negative: behind the camera). */
	depthOf(p: Vec3): number {
		return dot(sub(p, this.pos), this.fwd);
	}

	/** Picture spot of a 3D point; null behind the camera. */
	project(p: Vec3): [number, number] | null {
		const q = sub(p, this.pos);
		const z = dot(q, this.fwd);
		if (z <= 1e-6) return null;
		const x = dot(q, this.right) / z / (this.t * this.aspect);
		const y = dot(q, this.up) / z / this.t;
		return [(x + 1) / 2, (1 - y) / 2];
	}

	/** Width of the picture (metres) at `depth` along the view axis. */
	widthAt(depth: number): number {
		return 2 * depth * this.t * this.aspect;
	}

	/** A point `depth` metres along the view axis. */
	ahead(depth: number): Vec3 {
		return add(this.pos, scale(this.fwd, depth));
	}
}
