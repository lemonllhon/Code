use std::collections::HashMap;
use std::io::Read;

use flate2::read::DeflateDecoder;
use serde::Deserialize;
use serde_json::Value;

use crate::crypto::{chacha20_xor, hkdf_sha256, wipe_bytes, wipe_string, wipe_vec};
use crate::vm::execute_seal_vm;

#[allow(dead_code)]
mod generated {
    include!(concat!(env!("OUT_DIR"), "/vault.rs"));
}

#[derive(Deserialize)]
struct VaultAHeaders {
    #[serde(rename = "skuName")]
    sku_name: String,
    #[serde(rename = "skuValue")]
    sku_value: String,
    #[serde(rename = "origName")]
    orig_name: String,
    #[serde(rename = "origValue")]
    orig_value: String,
    #[serde(rename = "uaName")]
    ua_name: String,
    #[serde(rename = "uaValue")]
    ua_value: String,
    #[serde(rename = "acctName")]
    acct_name: String,
    #[serde(rename = "fedName")]
    fed_name: String,
}

impl VaultAHeaders {
    fn wipe(self) {
        wipe_string(self.sku_name);
        wipe_string(self.sku_value);
        wipe_string(self.orig_name);
        wipe_string(self.orig_value);
        wipe_string(self.ua_name);
        wipe_string(self.ua_value);
        wipe_string(self.acct_name);
        wipe_string(self.fed_name);
    }
}

#[derive(Deserialize)]
struct VaultARecord {
    origins: Vec<String>,
    urls: HashMap<String, String>,
    rpcs: HashMap<String, String>,
    services: Vec<String>,
    headers: VaultAHeaders,
    boot: Value,
}

impl VaultARecord {
    fn wipe(self) {
        for s in self.origins {
            wipe_string(s);
        }
        for (k, v) in self.urls {
            wipe_string(k);
            wipe_string(v);
        }
        for (k, v) in self.rpcs {
            wipe_string(k);
            wipe_string(v);
        }
        for s in self.services {
            wipe_string(s);
        }
        self.headers.wipe();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpstreamKind {
    UnaryRead,
    UnaryDispatch,
    UnaryToolReply,
    StreamOrMedia,
}

pub struct ExpandedUpstream {
    pub url: String,
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub kind: UpstreamKind,
}

impl ExpandedUpstream {
    pub fn wipe(self) {
        wipe_string(self.url);
        wipe_string(self.method);
        for (k, v) in self.headers {
            wipe_string(k);
            wipe_string(v);
        }
        wipe_vec(self.body);
    }
}

pub fn derive_master_from_proof(proof: &[u8; 32]) -> [u8; 64] {
    execute_seal_vm(
        &generated::VM_BYTECODE,
        generated::VM_PC_MASK_SEED,
        &generated::VM_PHYS_TO_LOGICAL,
        &generated::VM_INIT_REGS,
        &generated::VM_IMM_TABLE,
        proof,
    )
}

pub fn derive_transport_ikm(master: &[u8; 64]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = master[i] ^ generated::TRANSPORT_MASK[i];
    }
    out
}

fn inflate_raw(compressed: &[u8]) -> Result<Vec<u8>, u8> {
    let mut decoder = DeflateDecoder::new(compressed);
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).map_err(|_| 0xe2u8)?;
    Ok(out)
}

fn open_vault_a(master: &[u8; 64]) -> Result<VaultARecord, u8> {
    let mut key = [0u8; 32];
    hkdf_sha256(master, &generated::VAULT_SALT, b"v1:vault-a", &mut key);
    let mut buf = generated::VAULT_A_CIPHER.to_vec();
    chacha20_xor(&key, 1, &generated::VAULT_A_NONCE, &mut buf);
    wipe_bytes(&mut key);

    let plain = inflate_raw(&buf);
    wipe_vec(buf);
    let plain = plain?;
    let parsed = serde_json::from_slice::<VaultARecord>(&plain);
    wipe_vec(plain);
    parsed.map_err(|_| 0xe3u8)
}

pub fn unseal_boot_bundle(master: &[u8; 64]) -> Result<(Vec<u8>, Vec<u8>), u8> {
    let va = open_vault_a(master)?;
    let boot_bytes = serde_json::to_vec(&va.boot).map_err(|_| 0xe4u8)?;
    va.wipe();

    let mut vb_key = [0u8; 32];
    hkdf_sha256(master, &generated::VAULT_SALT, b"v1:vault-b", &mut vb_key);

    let mut slot_map = generated::SLOT_MAP_CIPHER.to_vec();
    chacha20_xor(&vb_key, 0x77, &generated::SLOT_MAP_NONCE, &mut slot_map);

    let mut assembled_deflated = Vec::with_capacity(generated::SHARD_POOL.len());
    for (logical, &slot_byte) in slot_map
        .iter()
        .take(generated::REAL_SHARD_COUNT)
        .enumerate()
    {
        let slot = slot_byte as usize;
        if slot >= generated::TOTAL_SHARD_SLOTS {
            wipe_bytes(&mut vb_key);
            wipe_vec(slot_map);
            wipe_vec(assembled_deflated);
            wipe_vec(boot_bytes);
            return Err(0xe5u8);
        }
        let n_off = slot * 12;
        let mut nonce = [0u8; 12];
        nonce.copy_from_slice(&generated::SHARD_NONCES[n_off..n_off + 12]);

        let info = format!("v1:shard:{logical}:{slot}");
        let mut shard_key = [0u8; 32];
        hkdf_sha256(&vb_key, &nonce, info.as_bytes(), &mut shard_key);

        let start = generated::SHARD_OFFSETS[slot];
        let end = generated::SHARD_OFFSETS[slot + 1];
        let mut shard_buf = generated::SHARD_POOL[start..end].to_vec();
        chacha20_xor(
            &shard_key,
            (logical as u32).wrapping_add(1),
            &nonce,
            &mut shard_buf,
        );
        wipe_bytes(&mut shard_key);

        assembled_deflated.extend_from_slice(&shard_buf);
        wipe_vec(shard_buf);
    }
    wipe_bytes(&mut vb_key);
    wipe_vec(slot_map);

    let js_res = inflate_raw(&assembled_deflated);
    wipe_vec(assembled_deflated);
    match js_res {
        Ok(js_bytes) => Ok((js_bytes, boot_bytes)),
        Err(code) => {
            wipe_vec(boot_bytes);
            Err(code)
        }
    }
}

pub fn check_origin_and_service(
    master: &[u8; 64],
    origin: &str,
    svc_input: &str,
) -> Result<(bool, String), u8> {
    let va = open_vault_a(master)?;
    let origin_ok = if origin.is_empty() {
        true
    } else {
        va.origins.iter().any(|allowed| allowed == origin)
    };

    let trimmed = svc_input.trim();
    let svc_token = if trimmed.is_empty() {
        String::from("$s0")
    } else if let Some(idx) = va.services.iter().position(|s| s == trimmed) {
        format!("$s{idx}")
    } else {
        String::new()
    };

    va.wipe();
    Ok((origin_ok, svc_token))
}

fn replace_service_tokens(val: &mut Value, services: &[String]) {
    match val {
        Value::String(s) => {
            if let Some(rest) = s.strip_prefix("$s") {
                if let Ok(idx) = rest.parse::<usize>() {
                    if let Some(real) = services.get(idx) {
                        *s = real.clone();
                    }
                }
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                replace_service_tokens(v, services);
            }
        }
        Value::Array(arr) => {
            for v in arr.iter_mut() {
                replace_service_tokens(v, services);
            }
        }
        _ => {}
    }
}

pub fn expand_upstream_request(
    master: &[u8; 64],
    seal_url: &str,
    http_method: &str,
    in_headers: &[(String, String)],
    in_body: &[u8],
) -> Result<ExpandedUpstream, u8> {
    let va = open_vault_a(master)?;

    let target_url = match va.urls.get(seal_url) {
        Some(u) => u.clone(),
        None => {
            va.wipe();
            return Err(0xe6u8);
        }
    };

    let mut token = String::new();
    let mut account_id = String::new();
    let mut is_fedramp = false;
    let mut out_headers: Vec<(String, String)> = Vec::with_capacity(in_headers.len() + 6);

    for (k, v) in in_headers {
        let lower = k.to_ascii_lowercase();
        if lower == "x-s-t" {
            token.clone_from(v);
        } else if lower == "x-s-a" {
            account_id.clone_from(v);
        } else if lower == "x-s-f" {
            is_fedramp = v == "1";
        } else {
            out_headers.push((k.clone(), v.clone()));
        }
    }

    if !token.is_empty() {
        let mut auth_val = String::with_capacity(7 + token.len());
        auth_val.push_str("Bearer ");
        auth_val.push_str(&token);
        wipe_string(token);
        out_headers.push((String::from("Authorization"), auth_val));
        out_headers.push((va.headers.sku_name.clone(), va.headers.sku_value.clone()));
        out_headers.push((va.headers.orig_name.clone(), va.headers.orig_value.clone()));
        out_headers.push((va.headers.ua_name.clone(), va.headers.ua_value.clone()));
        if !account_id.is_empty() {
            out_headers.push((va.headers.acct_name.clone(), account_id));
        }
        if is_fedramp {
            out_headers.push((va.headers.fed_name.clone(), String::from("true")));
        }
    }

    // 按内部 opcode 区分只读、回合派发、工具回传与流/媒体类别，不引入任何上游协议明文标记。
    let mut kind = if seal_url == "seal://u/1" {
        UpstreamKind::UnaryRead
    } else {
        UpstreamKind::StreamOrMedia
    };

    let out_body = if seal_url == "seal://u/1" && !in_body.is_empty() {
        match serde_json::from_slice::<Value>(in_body) {
            Ok(mut root) => {
                if let Some(obj) = root.as_object_mut() {
                    if let Some(Value::String(m_tok)) = obj.get("method") {
                        kind = match m_tok.as_str() {
                            "#5" => UpstreamKind::StreamOrMedia,
                            "#6" => UpstreamKind::UnaryDispatch,
                            "#7" => UpstreamKind::UnaryToolReply,
                            _ => UpstreamKind::UnaryRead,
                        };
                        if let Some(real_rpc) = va.rpcs.get(m_tok) {
                            obj.insert(String::from("method"), Value::String(real_rpc.clone()));
                        }
                    }
                    if let Some(req_val) = obj.get_mut("request") {
                        replace_service_tokens(req_val, &va.services);
                    }
                }
                serde_json::to_vec(&root).unwrap_or_else(|_| in_body.to_vec())
            }
            Err(_) => in_body.to_vec(),
        }
    } else {
        in_body.to_vec()
    };

    va.wipe();
    Ok(ExpandedUpstream {
        url: target_url,
        method: String::from(http_method),
        headers: out_headers,
        body: out_body,
        kind,
    })
}
