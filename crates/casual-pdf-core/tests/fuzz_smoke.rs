// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Deterministic mutation fuzz smoke for the lopdf-based core (the same code the
// browser runs as wasm): every mutated input must come back as Ok or Err — never
// a panic, never a hang. Fixed seed → reproducible in CI; raise the iteration
// count with CASUAL_FUZZ_ITERS for the nightly run.
//
//   cargo test --test fuzz_smoke -- --nocapture
use casual_pdf_core::redact::{redact_pdf, FracRect, PageRects};
use casual_pdf_core::restrict::{security_status, unlock_pdf};
use casual_pdf_core::textedit::list_text_runs;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::{Duration, Instant};

const FIXTURES: &[&str] = &[
    "sample.pdf",
    "multi.pdf",
    "form.pdf",
    "geom.pdf",
    "locked.pdf",
    "rc4-40.pdf",
    "xobjtext.pdf",
    "splitline.pdf",
];
const BUDGET: Duration = Duration::from_secs(5);

/// xorshift64* — tiny, deterministic, dependency-free.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

fn mutate(src: &[u8], rng: &mut Rng) -> Vec<u8> {
    let mut b = src.to_vec();
    match rng.below(8) {
        0 => {
            // bit flips
            for _ in 0..1 + rng.below(16) {
                let i = rng.below(b.len());
                b[i] ^= 1 << rng.below(8);
            }
        }
        1 => b.truncate(rng.below(b.len())), // truncation
        2 => {
            // integer overflow / huge numbers on a random digit run
            let i = rng.below(b.len());
            if let Some(p) = b[i..].iter().position(|c| c.is_ascii_digit()) {
                let at = i + p;
                let big = [
                    &b"99999999999999999999"[..],
                    b"2147483648",
                    b"-1",
                    b"4294967296",
                ][rng.below(4)];
                b.splice(at..at + 1, big.iter().copied());
            }
        }
        3 => {
            // huge declared /Length
            if let Some(p) = find(&b, b"/Length ") {
                b.splice(p + 8..p + 8, b"9999999999".iter().copied());
            }
        }
        4 => {
            // self-referencing object (recursive refs)
            if let Some(p) = find(&b, b" 0 obj") {
                let num_start = b[..p]
                    .iter()
                    .rposition(|c| !c.is_ascii_digit())
                    .map_or(0, |x| x + 1);
                let num = String::from_utf8_lossy(&b[num_start..p]).to_string();
                let inj = format!(" 0 obj\n<< /Kids [{num} 0 R] /Parent {num} 0 R /Pages {num} 0 R >>\nendobj\n{num}");
                b.splice(p..p, inj.bytes());
            }
        }
        5 => {
            // deeply nested arrays
            let at = rng.below(b.len());
            let depth = 2000 + rng.below(20000);
            let mut inj = vec![b'['; depth];
            inj.extend(std::iter::repeat_n(b']', depth));
            b.splice(at..at, inj);
        }
        6 => {
            // splice a chunk of the file into itself
            let a = rng.below(b.len());
            let len = rng.below(512).min(b.len() - a);
            let chunk = b[a..a + len].to_vec();
            let at = rng.below(b.len());
            b.splice(at..at, chunk);
        }
        _ => {
            // garbage bytes
            let at = rng.below(b.len());
            let n = 1 + rng.below(64);
            let junk: Vec<u8> = (0..n).map(|_| rng.next() as u8).collect();
            b.splice(at..at, junk);
        }
    }
    b
}

fn find(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).position(|w| w == n)
}

fn run_engines(input: &[u8]) {
    let rects = vec![PageRects {
        page_index: 0,
        rects: vec![FracRect {
            x: 0.1,
            y: 0.1,
            w: 0.5,
            h: 0.2,
        }],
    }];
    let _ = redact_pdf(input, &rects);
    let _ = security_status(input);
    let _ = unlock_pdf(input, "");
    let _ = list_text_runs(input, 0);
}

#[test]
fn mutated_inputs_never_panic_or_hang() {
    let iters: usize = std::env::var("CASUAL_FUZZ_ITERS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(60);
    let dir = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../tools/render-parity/fixtures/"
    );
    let mut rng = Rng(0x00C0_FFEE_D00D_F00D);
    let mut failures = Vec::new();
    let mut cases = 0;
    for name in FIXTURES {
        let src = std::fs::read(format!("{dir}{name}")).expect("fixture");
        for i in 0..iters {
            let input = mutate(&src, &mut rng);
            if std::env::var_os("CASUAL_FUZZ_TRACE").is_some() {
                eprintln!("case {name}#{i}");
                let _ = std::fs::write(std::env::temp_dir().join("casual-fuzz-last.pdf"), &input);
            }
            let t = Instant::now();
            let r = catch_unwind(AssertUnwindSafe(|| run_engines(&input)));
            let took = t.elapsed();
            cases += 1;
            if r.is_err() {
                let path = std::env::temp_dir().join(format!("casual-fuzz-{name}-{i}.pdf"));
                let _ = std::fs::write(&path, &input);
                failures.push(format!("PANIC {name}#{i} (saved {})", path.display()));
            } else if took > BUDGET {
                let path = std::env::temp_dir().join(format!("casual-fuzz-slow-{name}-{i}.pdf"));
                let _ = std::fs::write(&path, &input);
                failures.push(format!(
                    "SLOW {name}#{i}: {took:?} (saved {})",
                    path.display()
                ));
            }
        }
    }
    println!("fuzz smoke: {cases} cases");
    assert!(
        failures.is_empty(),
        "{} failure(s):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// Replay one saved case with per-engine timings:
/// `CASUAL_FUZZ_REPLAY=/tmp/x.pdf cargo test --release --test fuzz_smoke replay -- --nocapture`
#[test]
fn replay() {
    let Some(path) = std::env::var_os("CASUAL_FUZZ_REPLAY") else {
        return;
    };
    let input = std::fs::read(path).unwrap();
    let rects = vec![PageRects {
        page_index: 0,
        rects: vec![FracRect {
            x: 0.1,
            y: 0.1,
            w: 0.5,
            h: 0.2,
        }],
    }];
    let t = Instant::now();
    let r = redact_pdf(&input, &rects).map(|_| ());
    println!("redact {:?} {:?}", t.elapsed(), r.err());
    let t = Instant::now();
    println!("status {:?} {:?}", security_status(&input), t.elapsed());
    let t = Instant::now();
    println!(
        "unlock {:?} {:?}",
        unlock_pdf(&input, "").map(|_| ()),
        t.elapsed()
    );
    let t = Instant::now();
    println!(
        "runs {:?} {:?}",
        list_text_runs(&input, 0).map(|_| ()).err(),
        t.elapsed()
    );
}
