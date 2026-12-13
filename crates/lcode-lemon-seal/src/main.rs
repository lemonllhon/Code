#![forbid(unsafe_code)]

mod crypto;
mod frame;
mod net;
mod vault;
mod vm;

use std::collections::HashMap;
use std::io::{self, BufReader};
use std::sync::{Arc, Mutex};
use std::thread;

use crypto::{generate_nonce32, wipe_bytes, wipe_vec};
use frame::{
    derive_session_keys, read_raw_packet, write_raw_packet, BufBuilder, BufCursor, EncryptedReader,
    EncryptedWriter, OP_REQ_ABORT, OP_REQ_BOOT, OP_REQ_META, OP_REQ_UPSTREAM, OP_RES_BOOT,
    OP_RES_META, OP_TUNNEL_REQ, OP_UP_ERR,
};
use net::{execute_native_upstream, AgentPool, RequestAbortHandle};
use vault::{
    check_origin_and_service, derive_master_from_proof, derive_transport_ikm,
    expand_upstream_request, unseal_boot_bundle,
};

fn run_daemon() -> Result<(), u8> {
    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let mut raw_stdout = io::stdout();

    // 1. 发送 32 字节服务端随机挑战并读取 64 字节客户端握手帧
    let server_nonce = generate_nonce32();
    write_raw_packet(&mut raw_stdout, &server_nonce).map_err(|_| 0xc1u8)?;

    let mut hs = read_raw_packet(&mut reader, 64).map_err(|_| 0xc2u8)?;
    let mut static_proof = [0u8; 32];
    let mut client_nonce = [0u8; 32];
    static_proof.copy_from_slice(&hs[0..32]);
    client_nonce.copy_from_slice(&hs[32..64]);
    wipe_bytes(&mut hs);

    // 2. SealVm 密钥纠缠派生根密钥与会话流密钥（无布尔 CHECK_FN 跳转分支）
    let master = Arc::new(derive_master_from_proof(&static_proof));
    wipe_bytes(&mut static_proof);

    let mut transport_ikm = derive_transport_ikm(&master);
    let keys = derive_session_keys(&transport_ikm, &server_nonce, &client_nonce);
    wipe_bytes(&mut transport_ikm);
    wipe_bytes(&mut client_nonce);

    let mut enc_reader = EncryptedReader::new(reader, keys.c2s_enc, keys.c2s_mac);
    let enc_writer = Arc::new(Mutex::new(EncryptedWriter::new(
        raw_stdout,
        keys.s2c_enc,
        keys.s2c_mac,
    )));

    let pool = Arc::new(AgentPool::new());
    let active_aborts: Arc<Mutex<HashMap<u32, Arc<RequestAbortHandle>>>> =
        Arc::new(Mutex::new(HashMap::new()));

    while let Some((op, payload)) = enc_reader.read_frame().map_err(|_| 0xc3u8)? {
        let mut cur = BufCursor::new(&payload);
        match op {
            OP_REQ_BOOT => {
                let req_id = cur.get_u32()?;
                let (js_bytes, boot_bytes) = unseal_boot_bundle(&master)?;
                let mut b = BufBuilder::with_capacity(16 + js_bytes.len() + boot_bytes.len());
                b.put_u32(req_id);
                b.put_bytes(&js_bytes);
                b.put_bytes(&boot_bytes);
                wipe_vec(js_bytes);
                wipe_vec(boot_bytes);
                let out_pkt = b.into_vec();
                if let Ok(mut w) = enc_writer.lock() {
                    w.write_frame(OP_RES_BOOT, &out_pkt).map_err(|_| 0xc4u8)?;
                }
                wipe_vec(out_pkt);
            }
            OP_REQ_META => {
                let req_id = cur.get_u32()?;
                let origin = cur.get_string()?;
                let svc = cur.get_string()?;
                let (origin_ok, svc_tok) = check_origin_and_service(&master, &origin, &svc)?;
                let mut b = BufBuilder::with_capacity(16 + svc_tok.len());
                b.put_u32(req_id);
                b.put_u8(if origin_ok { 1 } else { 0 });
                b.put_str(&svc_tok);
                if let Ok(mut w) = enc_writer.lock() {
                    w.write_frame(OP_RES_META, &b.into_vec())
                        .map_err(|_| 0xc5u8)?;
                }
            }
            OP_REQ_UPSTREAM => {
                let req_id = cur.get_u32()?;
                let mode = cur.get_u8()?;
                let seal_url = cur.get_string()?;
                let method = cur.get_string()?;
                let headers = cur.get_headers()?;
                let body = cur.get_bytes()?.to_vec();
                let proxy_url = cur.get_string()?;
                let ca_pem = cur.get_bytes()?.to_vec();

                let expanded =
                    match expand_upstream_request(&master, &seal_url, &method, &headers, &body) {
                        Ok(exp) => exp,
                        Err(code) => {
                            let mut err_b = BufBuilder::new();
                            err_b.put_u32(req_id);
                            err_b.put_u8(0);
                            err_b.put_str(&format!("E_{code:02X}"));
                            if let Ok(mut w) = enc_writer.lock() {
                                let _ = w.write_frame(OP_UP_ERR, &err_b.into_vec());
                            }
                            continue;
                        }
                    };

                if mode == 1 {
                    // 单测确定性 fixture 隧道模式：在 Rust 栈内展开私有协议后交回宿主 mock fetch
                    let mut b = BufBuilder::with_capacity(128 + expanded.body.len());
                    b.put_u32(req_id);
                    b.put_str(&expanded.url);
                    b.put_str(&expanded.method);
                    b.put_headers(&expanded.headers);
                    b.put_bytes(&expanded.body);
                    expanded.wipe();
                    let pkt = b.into_vec();
                    if let Ok(mut w) = enc_writer.lock() {
                        w.write_frame(OP_TUNNEL_REQ, &pkt).map_err(|_| 0xc6u8)?;
                    }
                    wipe_vec(pkt);
                    continue;
                }

                // 生产模式：独立线程并发执行原生 rustls 请求，确保长连接 Attach 流不阻塞并发 AddUserMessage / 工具回传
                let abort_handle = Arc::new(RequestAbortHandle::new());
                if let Ok(mut map) = active_aborts.lock() {
                    map.insert(req_id, Arc::clone(&abort_handle));
                }
                let pool_ref = Arc::clone(&pool);
                let writer_ref = Arc::clone(&enc_writer);
                let aborts_ref = Arc::clone(&active_aborts);

                thread::spawn(move || {
                    execute_native_upstream(
                        &pool_ref,
                        &writer_ref,
                        req_id,
                        expanded,
                        &proxy_url,
                        &ca_pem,
                        &abort_handle,
                    );
                    if let Ok(mut map) = aborts_ref.lock() {
                        map.remove(&req_id);
                    }
                });
            }
            OP_REQ_ABORT => {
                let req_id = cur.get_u32()?;
                let handle = active_aborts
                    .lock()
                    .ok()
                    .and_then(|map| map.get(&req_id).cloned());
                if let Some(h) = handle {
                    h.abort();
                }
            }
            _ => return Err(0xc7u8),
        }
    }

    Ok(())
}

fn main() {
    let mut args = std::env::args_os().skip(1);
    if let Some(first) = args.next() {
        if first == "--doctor" {
            std::process::exit(0);
        }
        std::process::exit(2);
    }

    if let Err(code) = run_daemon() {
        std::process::exit(i32::from(code));
    }
}
