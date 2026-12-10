use execd_vfs::{resolve_scoped_path, PathAccess, WorkspaceCache};

use crate::{BuiltinCtx, StepResult};

const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256_hex(data: &[u8]) -> String {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let (blocks, rem) = data.as_chunks::<64>();
    for block in blocks {
        compress_block(&mut state, block);
    }
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut tail = [0u8; 128];
    tail[..rem.len()].copy_from_slice(rem);
    tail[rem.len()] = 0x80;

    if rem.len() < 56 {
        tail[56..64].copy_from_slice(&bit_len.to_be_bytes());
        compress_block(&mut state, tail[..64].try_into().unwrap());
    } else {
        tail[120..128].copy_from_slice(&bit_len.to_be_bytes());
        compress_block(&mut state, tail[..64].try_into().unwrap());
        compress_block(&mut state, tail[64..128].try_into().unwrap());
    }

    let mut hex = String::with_capacity(64);
    for word in state {
        use std::fmt::Write as _;
        let _ = write!(hex, "{:08x}", word);
    }
    hex
}

fn compress_block(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    for (i, chunk) in block.as_chunks::<4>().0.iter().enumerate() {
        w[i] = u32::from_be_bytes(*chunk);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(K256[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

pub fn builtin_sha256(
    prog: &str,
    args: &[String],
    stdin: &[u8],
    ctx: &mut BuiltinCtx,
) -> StepResult {
    let mut binary_marker = false;
    let mut algo = if prog == "sha256sum" { 256u32 } else { 1u32 };
    let mut files: Vec<&str> = Vec::new();
    let mut after_ddash = false;
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if !after_ddash && arg == "--" {
            after_ddash = true;
            idx += 1;
            continue;
        }
        if !after_ddash && arg.starts_with('-') && arg != "-" {
            match arg {
                "-b" | "--binary" => binary_marker = true,
                "-t" | "--text" => binary_marker = false,
                "-a" | "--algorithm" if prog == "shasum" => {
                    idx += 1;
                    let Some(val) = args.get(idx) else {
                        return StepResult::Unsupported;
                    };
                    let Ok(parsed) = val.parse::<u32>() else {
                        return StepResult::Unsupported;
                    };
                    algo = parsed;
                }
                _ if prog == "shasum" && arg.starts_with("-a") && arg.len() > 2 => {
                    let Ok(parsed) = arg[2..].parse::<u32>() else {
                        return StepResult::Unsupported;
                    };
                    algo = parsed;
                }
                _ if prog == "shasum" && arg.starts_with("--algorithm=") => {
                    let Ok(parsed) = arg["--algorithm=".len()..].parse::<u32>() else {
                        return StepResult::Unsupported;
                    };
                    algo = parsed;
                }
                _ => return StepResult::Unsupported,
            }
            idx += 1;
            continue;
        }
        files.push(arg);
        idx += 1;
    }

    if algo != 256 {
        return StepResult::Unsupported;
    }

    let sep = if binary_marker { " *" } else { "  " };
    if files.is_empty() {
        if !ctx.has_piped_stdin {
            return StepResult::Unsupported;
        }
        let digest = sha256_hex(stdin);
        return StepResult::ok(format!("{}{}-\n", digest, sep).into_bytes());
    }

    let mut out = Vec::new();
    let mut err = Vec::new();
    let mut code = 0;

    for target in files {
        if ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        if target == "-" {
            let digest = sha256_hex(stdin);
            out.extend_from_slice(format!("{}{}-\n", digest, sep).as_bytes());
            continue;
        }
        let Ok(resolved) = resolve_scoped_path(
            target,
            &ctx.cwd,
            ctx.workspace_root.as_deref(),
            PathAccess::Read,
        ) else {
            return StepResult::Unsupported;
        };
        if ctx.dry_run {
            continue;
        }
        match WorkspaceCache::global().read_file_bytes(&resolved) {
            Ok(bytes) => {
                let digest = sha256_hex(&bytes);
                out.extend_from_slice(format!("{}{}{}\n", digest, sep, target).as_bytes());
            }
            Err(e) => {
                code = 1;
                err.extend_from_slice(format!("{}: {}: {}\n", prog, target, e).as_bytes());
            }
        }
    }

    StepResult::full(code, out, err)
}

#[cfg(test)]
mod tests {
    use super::sha256_hex;

    #[test]
    fn sha256_matches_nist_fips_180_4_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        let large = vec![b'a'; 1_000_000];
        assert_eq!(
            sha256_hex(&large),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
    }
}
