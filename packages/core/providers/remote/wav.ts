// A WAV file around raw 16-bit little-endian mono PCM (what ElevenLabs returns for `pcm_<rate>`).
export function pcm16ToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
	const header = Buffer.alloc(44);
	header.write("RIFF", 0, "ascii");
	header.writeUInt32LE(36 + pcm.byteLength, 4);
	header.write("WAVE", 8, "ascii");
	header.write("fmt ", 12, "ascii");
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20); // PCM
	header.writeUInt16LE(1, 22); // mono
	header.writeUInt32LE(sampleRate, 24);
	header.writeUInt32LE(sampleRate * 2, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36, "ascii");
	header.writeUInt32LE(pcm.byteLength, 40);
	const out = new Uint8Array(44 + pcm.byteLength);
	out.set(header, 0);
	out.set(pcm, 44);
	return out;
}
