// Optional e2e renderer. Write transparent RGBA frames with a moving cyan stripe.
use std::io::{self, Write};

fn main() -> io::Result<()> {
    let mut args = std::env::args()
        .skip(1)
        .map(|s| s.parse::<usize>().unwrap());
    let (w, h, frames) = (
        args.next().unwrap(),
        args.next().unwrap(),
        args.next().unwrap(),
    );
    let mut out = io::BufWriter::new(io::stdout().lock());
    for t in 0..frames {
        for _ in 0..h {
            for x in 0..w {
                let alpha = if (x + t * 3) % w < w / 4 { 255 } else { 0 };
                out.write_all(&[30, 200, 250, alpha])?;
            }
        }
    }
    out.flush()
}
