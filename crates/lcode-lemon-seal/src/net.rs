use std::collections::HashMap;
use std::io::{Read, Stdout};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use ureq::tls::{Certificate, PemItem, RootCerts, TlsConfig, parse_pem};
use ureq::{Agent, Proxy};

use crate::crypto::sha256;
use crate::frame::{BufBuilder, EncryptedWriter, OP_UP_CHUNK, OP_UP_END, OP_UP_ERR, OP_UP_HEAD};
use crate::vault::ExpandedUpstream;

pub struct AgentPool {
    agents: Mutex<HashMap<(String, [u8; 32]), Agent>>,
}

impl AgentPool {
    pub fn new() -> Self {
        Self {
            agents: Mutex::new(HashMap::new()),
        }
    }

    fn resolve(&self, proxy_url: &str, ca_pem: &[u8]) -> Result<Agent, String> {
        let ca_digest = sha256(ca_pem);
        let key = (String::from(proxy_url), ca_digest);
        if let Ok(guard) = self.agents.lock() {
            if let Some(existing) = guard.get(&key) {
                return Ok(existing.clone());
            }
        }

        // 显式锁定 ring 后端，避免 aws-lc-sys 引入 C __FILE__ 编译机路径残留及额外 PE 导出符号
        #[allow(deprecated)]
        let ring_provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut tls_builder =
            TlsConfig::builder().unversioned_rustls_crypto_provider(ring_provider);
        if !ca_pem.is_empty() {
            let mut certs: Vec<Certificate<'static>> = Vec::new();
            for item in parse_pem(ca_pem) {
                if let Ok(PemItem::Certificate(cert)) = item {
                    certs.push(cert.to_owned());
                }
            }
            if !certs.is_empty() {
                tls_builder = tls_builder.root_certs(RootCerts::new_with_certs(&certs));
            }
        }
        let tls_cfg = tls_builder.build();

        let mut cfg_builder = Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .tls_config(tls_cfg);

        if !proxy_url.is_empty() {
            let proxy = Proxy::new(proxy_url).map_err(|e| format!("E_PROXY: {e}"))?;
            cfg_builder = cfg_builder.proxy(Some(proxy));
        } else {
            cfg_builder = cfg_builder.proxy(None);
        }

        let agent = cfg_builder.build().new_agent();
        if let Ok(mut guard) = self.agents.lock() {
            if guard.len() > 16 {
                guard.clear();
            }
            guard.insert(key, agent.clone());
        }
        Ok(agent)
    }
}

fn send_error(
    writer: &Arc<Mutex<EncryptedWriter<Stdout>>>,
    req_id: u32,
    is_abort: bool,
    msg: &str,
) {
    let mut b = BufBuilder::with_capacity(16 + msg.len());
    b.put_u32(req_id);
    b.put_u8(if is_abort { 1 } else { 0 });
    b.put_str(msg);
    if let Ok(mut guard) = writer.lock() {
        let _ = guard.write_frame(OP_UP_ERR, &b.into_vec());
    }
}

pub fn execute_native_upstream(
    pool: &AgentPool,
    writer: &Arc<Mutex<EncryptedWriter<Stdout>>>,
    req_id: u32,
    expanded: ExpandedUpstream,
    proxy_url: &str,
    ca_pem: &[u8],
    aborted: &Arc<AtomicBool>,
) {
    if aborted.load(Ordering::Acquire) {
        expanded.wipe();
        send_error(writer, req_id, true, "Aborted");
        return;
    }

    let agent = match pool.resolve(proxy_url, ca_pem) {
        Ok(a) => a,
        Err(msg) => {
            expanded.wipe();
            send_error(writer, req_id, false, &msg);
            return;
        }
    };

    let is_get = expanded.method.eq_ignore_ascii_case("GET");
    let call_res = if is_get {
        let mut req = agent.get(&expanded.url);
        for (k, v) in &expanded.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let res = req.call();
        expanded.wipe();
        res
    } else {
        let mut req = agent.post(&expanded.url);
        for (k, v) in &expanded.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let body_slice = expanded.body.clone();
        expanded.wipe();
        req.send(&body_slice[..])
    };

    if aborted.load(Ordering::Acquire) {
        send_error(writer, req_id, true, "Aborted");
        return;
    }

    let mut resp = match call_res {
        Ok(r) => r,
        Err(err) => {
            send_error(writer, req_id, false, &err.to_string());
            return;
        }
    };

    let status = resp.status().as_u16();
    // 与 fetch(..., { redirect: "error" }) 保持严格等价：禁止静默跟随或放行 3xx 重定向
    if (300..400).contains(&status) {
        send_error(writer, req_id, false, "Unexpected redirect");
        return;
    }

    let mut resp_headers = Vec::new();
    for (name, val) in resp.headers() {
        if let Ok(v_str) = val.to_str() {
            resp_headers.push((String::from(name.as_str()), String::from(v_str)));
        }
    }

    let mut head_pkt = BufBuilder::new();
    head_pkt.put_u32(req_id);
    head_pkt.put_u16(status);
    head_pkt.put_headers(&resp_headers);
    if let Ok(mut guard) = writer.lock() {
        if guard.write_frame(OP_UP_HEAD, &head_pkt.into_vec()).is_err() {
            return;
        }
    }

    let mut reader = resp.body_mut().as_reader();
    let mut chunk_buf = [0u8; 8192];
    loop {
        if aborted.load(Ordering::Acquire) {
            send_error(writer, req_id, true, "Aborted");
            return;
        }
        match reader.read(&mut chunk_buf) {
            Ok(0) => break,
            Ok(n) => {
                if aborted.load(Ordering::Acquire) {
                    send_error(writer, req_id, true, "Aborted");
                    return;
                }
                let mut pkt = BufBuilder::with_capacity(8 + n);
                pkt.put_u32(req_id);
                pkt.put_bytes(&chunk_buf[..n]);
                if let Ok(mut guard) = writer.lock() {
                    if guard.write_frame(OP_UP_CHUNK, &pkt.into_vec()).is_err() {
                        return;
                    }
                }
            }
            Err(err) => {
                let is_ab = aborted.load(Ordering::Acquire);
                send_error(writer, req_id, is_ab, &err.to_string());
                return;
            }
        }
    }

    let mut end_pkt = BufBuilder::with_capacity(4);
    end_pkt.put_u32(req_id);
    if let Ok(mut guard) = writer.lock() {
        let _ = guard.write_frame(OP_UP_END, &end_pkt.into_vec());
    }
}
