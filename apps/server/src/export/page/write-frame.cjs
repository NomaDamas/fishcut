/** Write one RGBA frame and settle on the stream callback, including asynchronous write errors. */
function writeFrame(stdin, rgba) {
	return new Promise((resolve, reject) => {
		if (stdin.destroyed || stdin.writableEnded || !stdin.writable)
			return reject(new Error("ffmpeg input is not writable"));
		try {
			stdin.write(Buffer.from(rgba), (error) =>
				error ? reject(error) : resolve(),
			);
		} catch (error) {
			reject(error);
		}
	});
}

module.exports = { writeFrame };
