use std::io::{self, Read, Write};

use crate::crypto::{chacha20_xor, ct_eq, hkdf_sha256, hmac_sha256, wipe_bytes};

pub const OP_REQ_BOOT: u8 = 0x11;
pub const OP_REQ_META: u8 = 0x12;
pub const OP_REQ_UPSTREAM: u8 = 0x13;
pub const OP_REQ_ABORT: u8 = 0x14;

pub const OP_RES_BOOT: u8 = 0x81;
pub const OP_RES_META: u8 = 0x82;
pub const OP_UP_HEAD: u8 = 0x83;
pub const OP_UP_CHUNK: u8 = 0x84;
pub const OP_UP_END: u8 = 0x85;
pub const OP_UP_ERR: u8 = 0x86;
pub const OP_TUNNEL_REQ: u8 = 0x90;

const MAX_FRAME_LEN: usize = 64 * 1024 * 1024;

pub struct SessionKeys {
    pub c2s_enc: [u8; 32],
    pub c2s_mac: [u8; 32],
    pub s2c_enc: [u8; 32],
    pub s2c_mac: [u8; 32],
}

pub fn derive_session_keys(
    transport_ikm: &[u8; 32],
    server_nonce: &[u8; 32],
    client_nonce: &[u8; 32],
) -> SessionKeys {
    let mut salt = [0u8; 64];
    salt[..32].copy_from_slice(server_nonce);
    salt[32..64].copy_from_slice(client_nonce);

    let mut mat = [0u8; 128];
    hkdf_sha256(transport_ikm, &salt, b"v1:session", &mut mat);
    wipe_bytes(&mut salt);

    let mut c2s_enc = [0u8; 32];
    let mut c2s_mac = [0u8; 32];
    let mut s2c_enc = [0u8; 32];
    let mut s2c_mac = [0u8; 32];
    c2s_enc.copy_from_slice(&mat[0..32]);
    c2s_mac.copy_from_slice(&mat[32..64]);
    s2c_enc.copy_from_slice(&mat[64..96]);
    s2c_mac.copy_from_slice(&mat[96..128]);
    wipe_bytes(&mut mat);

    SessionKeys {
        c2s_enc,
        c2s_mac,
        s2c_enc,
        s2c_mac,
    }
}

pub fn write_raw_packet<W: Write>(w: &mut W, payload: &[u8]) -> io::Result<()> {
    let len = payload.len() as u32;
    w.write_all(&len.to_be_bytes())?;
    w.write_all(payload)?;
    w.flush()
}

pub fn read_raw_packet<R: Read>(r: &mut R, exact_len: usize) -> io::Result<Vec<u8>> {
    let mut len_buf = [0u8; 4];
    r.read_exact(&mut len_buf)?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len != exact_len {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "E_PKT"));
    }
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf)?;
    Ok(buf)
}

pub struct EncryptedReader<R: Read> {
    inner: R,
    enc_key: [u8; 32],
    mac_key: [u8; 32],
    seq: u64,
}

impl<R: Read> EncryptedReader<R> {
    pub fn new(inner: R, enc_key: [u8; 32], mac_key: [u8; 32]) -> Self {
        Self {
            inner,
            enc_key,
            mac_key,
            seq: 0,
        }
    }

    pub fn read_frame(&mut self) -> io::Result<Option<(u8, Vec<u8>)>> {
        let mut len_buf = [0u8; 4];
        match self.inner.read_exact(&mut len_buf) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(e),
        }
        let frame_len = u32::from_be_bytes(len_buf) as usize;
        if !(17..=MAX_FRAME_LEN).contains(&frame_len) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "E_FLEN"));
        }
        let mut wire = vec![0u8; frame_len];
        self.inner.read_exact(&mut wire)?;

        self.seq = self.seq.wrapping_add(1);
        let cipher_len = frame_len - 16;
        let (cipher_part, tag_part) = wire.split_at_mut(cipher_len);

        let mut mac_input = Vec::with_capacity(8 + cipher_len);
        mac_input.extend_from_slice(&self.seq.to_le_bytes());
        mac_input.extend_from_slice(cipher_part);
        let mac_full = hmac_sha256(&self.mac_key, &mac_input);
        if !ct_eq(&mac_full[..16], tag_part) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "E_MAC"));
        }

        let mut nonce = [0u8; 12];
        nonce[4..12].copy_from_slice(&self.seq.to_le_bytes());
        chacha20_xor(&self.enc_key, 1, &nonce, cipher_part);

        let op = cipher_part[0];
        let payload = cipher_part[1..].to_vec();
        wipe_bytes(&mut wire);
        Ok(Some((op, payload)))
    }
}

pub struct EncryptedWriter<W: Write> {
    inner: W,
    enc_key: [u8; 32],
    mac_key: [u8; 32],
    seq: u64,
}

impl<W: Write> EncryptedWriter<W> {
    pub fn new(inner: W, enc_key: [u8; 32], mac_key: [u8; 32]) -> Self {
        Self {
            inner,
            enc_key,
            mac_key,
            seq: 0,
        }
    }

    pub fn write_frame(&mut self, opcode: u8, payload: &[u8]) -> io::Result<()> {
        self.seq = self.seq.wrapping_add(1);
        let mut plain = Vec::with_capacity(1 + payload.len());
        plain.push(opcode);
        plain.extend_from_slice(payload);

        let mut nonce = [0u8; 12];
        nonce[4..12].copy_from_slice(&self.seq.to_le_bytes());
        chacha20_xor(&self.enc_key, 1, &nonce, &mut plain);

        let mut mac_input = Vec::with_capacity(8 + plain.len());
        mac_input.extend_from_slice(&self.seq.to_le_bytes());
        mac_input.extend_from_slice(&plain);
        let mac_full = hmac_sha256(&self.mac_key, &mac_input);

        let total_len = (plain.len() + 16) as u32;
        self.inner.write_all(&total_len.to_be_bytes())?;
        self.inner.write_all(&plain)?;
        self.inner.write_all(&mac_full[..16])?;
        self.inner.flush()?;
        wipe_bytes(&mut plain);
        Ok(())
    }
}

pub struct BufBuilder {
    buf: Vec<u8>,
}

impl BufBuilder {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    pub fn with_capacity(cap: usize) -> Self {
        Self {
            buf: Vec::with_capacity(cap),
        }
    }

    pub fn put_u8(&mut self, v: u8) {
        self.buf.push(v);
    }

    pub fn put_u16(&mut self, v: u16) {
        self.buf.extend_from_slice(&v.to_be_bytes());
    }

    pub fn put_u32(&mut self, v: u32) {
        self.buf.extend_from_slice(&v.to_be_bytes());
    }

    pub fn put_bytes(&mut self, b: &[u8]) {
        self.put_u32(b.len() as u32);
        self.buf.extend_from_slice(b);
    }

    pub fn put_str(&mut self, s: &str) {
        self.put_bytes(s.as_bytes());
    }

    pub fn put_headers(&mut self, headers: &[(String, String)]) {
        self.put_u16(headers.len() as u16);
        for (k, v) in headers {
            self.put_str(k);
            self.put_str(v);
        }
    }

    pub fn into_vec(self) -> Vec<u8> {
        self.buf
    }
}

pub struct BufCursor<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> BufCursor<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    pub fn get_u8(&mut self) -> Result<u8, u8> {
        if self.pos + 1 > self.data.len() {
            return Err(0xd0);
        }
        let v = self.data[self.pos];
        self.pos += 1;
        Ok(v)
    }

    pub fn get_u16(&mut self) -> Result<u16, u8> {
        if self.pos + 2 > self.data.len() {
            return Err(0xd1);
        }
        let v = u16::from_be_bytes([self.data[self.pos], self.data[self.pos + 1]]);
        self.pos += 2;
        Ok(v)
    }

    pub fn get_u32(&mut self) -> Result<u32, u8> {
        if self.pos + 4 > self.data.len() {
            return Err(0xd2);
        }
        let v = u32::from_be_bytes([
            self.data[self.pos],
            self.data[self.pos + 1],
            self.data[self.pos + 2],
            self.data[self.pos + 3],
        ]);
        self.pos += 4;
        Ok(v)
    }

    pub fn get_bytes(&mut self) -> Result<&'a [u8], u8> {
        let len = self.get_u32()? as usize;
        if self.pos + len > self.data.len() {
            return Err(0xd3);
        }
        let slice = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Ok(slice)
    }

    pub fn get_string(&mut self) -> Result<String, u8> {
        let b = self.get_bytes()?;
        std::str::from_utf8(b).map(String::from).map_err(|_| 0xd4)
    }

    pub fn get_headers(&mut self) -> Result<Vec<(String, String)>, u8> {
        let count = self.get_u16()? as usize;
        let mut out = Vec::with_capacity(count.min(128));
        for _ in 0..count {
            let k = self.get_string()?;
            let v = self.get_string()?;
            out.push((k, v));
        }
        Ok(out)
    }
}
