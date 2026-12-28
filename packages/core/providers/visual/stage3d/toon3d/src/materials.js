// The shared material set: the office cast and the desk props, and the helpers both build with.
(function (T3) {
  const THREE = window.THREE;
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const phys = (o) => new THREE.MeshPhysicalMaterial(o);

  let M = null;
  function materials() {
    if (M) return M;
    M = {
      skin: phys({ color: 0xe8b08e, roughness: 0.62, sheen: 0.4, sheenColor: new THREE.Color(0xffd0b8), sheenRoughness: 0.6, emissive: 0xc8693a, emissiveIntensity: 0.14 }),
      hair: std({ color: 0x2b2522, roughness: 0.78 }),
      frame: std({ color: 0x1c2233, roughness: 0.35, metalness: 0.2 }),
      eyeWhite: phys({ color: 0xf2eee8, roughness: 0.15, clearcoat: 1 }),
      iris: phys({ color: 0x4a3322, roughness: 0.2, clearcoat: 1 }),
      mouth: std({ color: 0x2a0d0b, roughness: 0.9 }),
      tongue: std({ color: 0xc85a5a, roughness: 0.6 }),
      cardigan: std({ color: 0xd98f2b, roughness: 0.88 }),
      slacks: std({ color: 0x2c3550, roughness: 0.85 }),
      shoe: std({ color: 0x3b2a22, roughness: 0.5 }),
      paper: std({ color: 0xece8de, roughness: 0.9 }),
      manila: std({ color: 0xe2bf7a, roughness: 0.85 }),
      deskTop: std({ color: 0xb98a5a, roughness: 0.62 }),
      deskBody: std({ color: 0xe9e5dc, roughness: 0.8 }),
      plastic: phys({ color: 0x20232b, roughness: 0.35, clearcoat: 0.5 }),
      alu: phys({ color: 0xb9bdc4, metalness: 0.9, roughness: 0.38 }),
      purple: phys({ color: 0x5338c2, roughness: 0.35, clearcoat: 0.6 }),
      glass: phys({ color: 0xdfe6ff, roughness: 0.05, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false }),
      stampWood: std({ color: 0x8a4f2a, roughness: 0.5 }),
      rubber: std({ color: 0xb3161e, roughness: 0.7 }),
    };
    return M;
  }

  // Every mesh under o casts and receives shadows.
  function shadowAll(o) {
    o.traverse((c) => {
      if (c.isMesh) {
        c.castShadow = true;
        c.receiveShadow = true;
      }
    });
    return o;
  }

  Object.assign(T3, { materials, std, phys, shadowAll });
})(window.Toon3D);
