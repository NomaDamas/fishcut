// A lanyard badge: a white card with a coloured top band and a word, hung from two strap halves. Its origin is the strap's top, at
// the neck, so the wear motion only has to put that point on the body.
const COLORS = { red: '#D3302B', blue: '#2B5FD3', green: '#2E8B4A', black: '#222222' };
function build(kit, p) {
  const { THREE } = kit;
  const color = COLORS[p.color];
  const g = new THREE.Group();
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 320;
  const x = c.getContext('2d');
  x.fillStyle = '#FFFFFF';
  x.fillRect(0, 0, 256, 320);
  x.fillStyle = color;
  x.fillRect(0, 0, 256, 70);
  if (p.text) {
    x.font = `800 ${Math.min(92, Math.floor(1100 / Math.max(5, p.text.length * 2.4)))}px Pretendard`;
    x.textAlign = 'center';
    x.fillText(p.text, 128, 205);
  }
  x.fillStyle = '#222222';
  x.fillRect(48, 240, 160, 18);
  x.fillRect(78, 272, 100, 14);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const plain = new THREE.MeshStandardMaterial({ color: '#EEEEEE' });
  const card = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.004), [plain, plain, plain, plain, new THREE.MeshBasicMaterial({ map: tex }), plain]);
  card.position.set(0, -p.strap - 0.05, 0);
  g.add(card);
  const strap = new THREE.MeshStandardMaterial({ color, roughness: 0.6 });
  for (const s of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.008, p.strap + 0.01, 0.003), strap);
    b.position.set(s * 0.025, -p.strap / 2, -0.001);
    b.rotation.z = s * 0.35;
    g.add(b);
  }
  g.userData.collider = 'badge';
  return g;
}
