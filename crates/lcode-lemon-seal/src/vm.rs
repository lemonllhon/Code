use std::hint::black_box;

const ODD_CONSTS: [u64; 8] = [
    0x9e3779b97f4a7c15,
    0xbf58476d1ce4e5b9,
    0x94d049bb133111eb,
    0xd6e8feb86659fd93,
    0xa0761d6478bd642f,
    0xe7037ed1a0b428db,
    0x8ebc6af09c88c6e3,
    0x589965cc75374cc3,
];

#[inline(always)]
fn rotl64(v: u64, s: u32) -> u64 {
    let sh = s & 63;
    if sh == 0 {
        v
    } else {
        v.rotate_left(sh)
    }
}

/// 纯数据内存微型虚拟机：吸收宿主握手证明并派生 64 字节根密钥，全程零布尔校验跳转分支（消除 CHECK_FN）。
pub fn execute_seal_vm(
    bytecode: &[u8],
    pc_mask_seed: u8,
    phys_to_logical: &[u8; 16],
    init_regs: &[u64; 8],
    imm_table: &[u64; 16],
    proof: &[u8; 32],
) -> [u8; 64] {
    let mut regs = *init_regs;
    let proof_words = [
        u64::from_le_bytes([
            proof[0], proof[1], proof[2], proof[3], proof[4], proof[5], proof[6], proof[7],
        ]),
        u64::from_le_bytes([
            proof[8], proof[9], proof[10], proof[11], proof[12], proof[13], proof[14], proof[15],
        ]),
        u64::from_le_bytes([
            proof[16], proof[17], proof[18], proof[19], proof[20], proof[21], proof[22], proof[23],
        ]),
        u64::from_le_bytes([
            proof[24], proof[25], proof[26], proof[27], proof[28], proof[29], proof[30], proof[31],
        ]),
    ];

    let mut decoy_a: u64 = black_box(0x243f6a8885a308d3);
    let mut decoy_b: u64 = black_box(0x13198a2e03707344);
    let instr_count = bytecode.len() / 4;

    for pc in 0..instr_count {
        let base = pc * 4;
        let mask = (pc_mask_seed as usize).wrapping_add(pc.wrapping_mul(37)) as u8;
        let phys = ((bytecode[base] ^ mask) & 0x0f) as usize;
        let op = phys_to_logical[phys];
        let a = (bytecode[base + 1] & 7) as usize;
        let b = bytecode[base + 2];
        let c = bytecode[base + 3];

        match op {
            0 => {
                let w = proof_words[(b & 3) as usize];
                let mixed = if c == 0 { w } else { rotl64(w, 29) };
                regs[a] ^= mixed;
            }
            1 => {
                let shift = (c as u32) & 63;
                let sh = if shift == 0 { 1 } else { shift };
                regs[a] = rotl64(regs[a].wrapping_add(regs[(b & 7) as usize]), sh);
            }
            2 => {
                regs[a] = (regs[a] ^ regs[(b & 7) as usize])
                    .wrapping_mul(ODD_CONSTS[(c & 7) as usize]);
            }
            3 => {
                for i in 0..8usize {
                    let nxt = (i + 1) & 7;
                    let opp = (i + 4) & 7;
                    regs[i] = regs[i].wrapping_add(rotl64(regs[nxt], (13 + i) as u32));
                    regs[opp] = rotl64(regs[opp] ^ regs[i], (7 + i * 3) as u32);
                }
            }
            4 => {
                let x = black_box(regs[(b & 7) as usize] ^ decoy_a);
                let parity = x.wrapping_mul(x.wrapping_add(1)) & 1;
                regs[a] ^= parity.wrapping_mul(ODD_CONSTS[(c & 7) as usize]);
            }
            5 => {
                let rb = (b & 7) as usize;
                regs.swap(a, rb);
            }
            6 => {
                regs[a] ^= imm_table[(b & 15) as usize];
            }
            7 => {
                let sh = (b as u32) & 63;
                decoy_a = rotl64(decoy_a ^ regs[a], if sh == 0 { 7 } else { sh });
            }
            8 => {
                let sh = (b as u32) & 63;
                regs[a] = rotl64(regs[a], if sh == 0 { 3 } else { sh })
                    .wrapping_add(ODD_CONSTS[(c & 7) as usize]);
            }
            9 => {
                let sum = regs[(b & 7) as usize].wrapping_add(regs[(c & 7) as usize]);
                regs[a] ^= rotl64(sum, 19);
            }
            10 => {
                let v = black_box(regs[(b & 7) as usize] ^ decoy_b);
                let z = v ^ v;
                regs[a] = regs[a].wrapping_add(z);
            }
            11 => {
                let t = decoy_a.wrapping_add(regs[a]);
                decoy_a = decoy_b ^ regs[(b & 7) as usize];
                decoy_b = t;
            }
            12 => break,
            _ => {}
        }
    }

    let mut out = [0u8; 64];
    for (i, reg) in regs.iter().enumerate() {
        out[i * 8..(i + 1) * 8].copy_from_slice(&reg.to_le_bytes());
    }
    for r in &mut regs {
        *r = 0;
    }
    black_box(&regs);
    out
}
