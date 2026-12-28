// The pixel-free scene runner that the scene checks share (continuity.js, overlap.js): a sandboxed page with three.js and the
// toon3d sources loaded, and one kit cut built in it, so a check reads the same modules a render runs.
//   page(libs, { before })   a fresh vm context with every library evaluated in order; canvases answer every 2D call and draw
//                            nothing. before(sandbox) runs after the libraries and before any cut is built (overlap.js wraps the
//                            voxel Blocks class there so each geometry keeps its boxes).
//   buildCut(sb, kitScene, cut, { fps, w, h })   runs the kit scene for one cut and returns { built, camera, T3, THREE }:
//                            built.update(t) poses the cut at t seconds.
const vm = require('node:vm');

function page(libs, { before } = {}) {
  const noop = () => {};
  const ctx2d = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern' ? () => ({ addColorStop: noop }) : k === 'measureText' ? () => ({ width: 10 }) : k === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : noop),
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  });
  const canvas = () => ({ width: 1, height: 1, style: {}, getContext: () => ctx2d, addEventListener: noop, removeEventListener: noop });
  const sandbox = { console, atob, btoa };
  sandbox.window = sandbox;
  sandbox.document = { createElement: canvas, createElementNS: canvas, documentElement: { style: {} } };
  vm.createContext(sandbox);
  for (const code of libs) vm.runInContext(code, sandbox);
  if (before) before(sandbox);
  return sandbox;
}

function buildCut(sb, kitScene, cut, { fps, w, h }) {
  const T3 = sb.Toon3D;
  const THREE = sb.THREE;
  let build = null;
  T3.shot = (name, b) => {
    build = b;
  };
  T3.tex = () => new THREE.Texture();
  sb.TOON3D = { shot: { shot: cut.id, opts: cut } };
  vm.runInContext(kitScene, sb);
  const built = build({ makePaintedStage: () => new THREE.Scene(), W: w, H: h, fps, frames: cut.frames, duration: cut.frames / fps, cues: {}, opts: cut, tex: T3.tex });
  return { built, camera: built.camera, T3, THREE };
}

module.exports = { page, buildCut };
