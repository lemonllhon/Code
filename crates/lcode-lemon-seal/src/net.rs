use std::collections::HashMap;
use std::io::{Read, Stdout};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ureq::config::Config;
use ureq::tls::{parse_pem, Certificate, PemItem, RootCerts, TlsConfig};
use ureq::{Agent, Proxy};

use crate::crypto::sha256;
use crate::frame::{BufBuilder, EncryptedWriter, OP_UP_CHUNK, OP_UP_END, OP_UP_ERR, OP_UP_HEAD};
use crate::vault::ExpandedUpstream;

#[derive(Clone)]
struct PooledEntry {
    config: Config,
    pooled_agent: Agent,
}

pub struct RequestAbortHandle {
    aborted: AtomicBool,
    dedicated_agent: Mutex<Option<Agent>>,
}

impl RequestAbortHandle {
    pub fn new() -> Self {
        Self {
            aborted: AtomicBool::new(false),
            dedicated_agent: Mutex::new(None),
        }
    }

    pub fn is_aborted(&self) -> bool {
        self.aborted.load(Ordering::Acquire)
    }

    fn bind_dedicated_agent(&self, agent: Agent) {
        if let Ok(mut slot) = self.dedicated_agent.lock() {
            if self.is_aborted() {
                agent.shutdown();
            } else {
                *slot = Some(agent);
            }
        }
    }

    // 根因：云端回合进入工具调用等待时不会向旧 Attach 流发送任何字节，仅置 AtomicBool 无法唤醒同步阻塞的 reader.read()，
    // 导致挂起回合与工作线程长期占住上游流连接。修复依据：长流使用共享 TlsConfig 派生的独立 Agent，取消时直接 shutdown 底层 socket。
    pub fn abort(&self) {
        self.aborted.store(true, Ordering::Release);
        let agent = self
            .dedicated_agent
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some(a) = agent {
            a.shutdown();
        }
    }
}

pub struct AgentPool {
    agents: Mutex<HashMap<(String, [u8; 32]), PooledEntry>>,
}

impl AgentPool {
    pub fn new() -> Self {
        Self {
            agents: Mutex::new(HashMap::new()),
        }
    }

    fn resolve(&self, proxy_url: &str, ca_pem: &[u8]) -> Result<PooledEntry, String> {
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
            .timeout_connect(Some(Duration::from_secs(20)))
            .tls_config(tls_cfg);

        if !proxy_url.is_empty() {
            let proxy = Proxy::new(proxy_url).map_err(|e| format!("E_PROXY: {e}"))?;
            cfg_builder = cfg_builder.proxy(Some(proxy));
        } else {
            cfg_builder = cfg_builder.proxy(None);
        }

        let config = cfg_builder.build();
        let entry = PooledEntry {
            pooled_agent: config.clone().new_agent(),
            config,
        };
        if let Ok(mut guard) = self.agents.lock() {
            if guard.len() > 16 {
                guard.clear();
            }
            guard.insert(key, entry.clone());
        }
        Ok(entry)
    }
}

fn is_isolated_cancellable_request(expanded: &ExpandedUpstream) -> bool {
    if expanded.url.contains("/images/") {
        return true;
    }
    expanded.headers.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("accept") && (v.contains("ndjson") || v.contains("event-stream"))
    })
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
    abort_handle: &Arc<RequestAbortHandle>,
) {
    if abort_handle.is_aborted() {
        expanded.wipe();
        send_error(writer, req_id, true, "Aborted");
        return;
    }

    let entry = match pool.resolve(proxy_url, ca_pem) {
        Ok(a) => a,
        Err(msg) => {
            expanded.wipe();
            send_error(writer, req_id, false, &msg);
            return;
        }
    };

    let isolated = is_isolated_cancellable_request(&expanded);
    let agent = if isolated {
        let dedicated = entry.config.new_agent();
        abort_handle.bind_dedicated_agent(dedicated.clone());
        dedicated
    } else {
        entry.pooled_agent
    };

    let cleanup_agent = agent.clone();
    let cleanup_dedicated = move || {
        if isolated {
            cleanup_agent.clone().shutdown();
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

    if abort_handle.is_aborted() {
        cleanup_dedicated();
        send_error(writer, req_id, true, "Aborted");
        return;
    }

    let mut resp = match call_res {
        Ok(r) => r,
        Err(err) => {
            let is_ab = abort_handle.is_aborted();
            let err_msg = if is_ab {
                String::from("Aborted")
            } else {
                err.to_string()
            };
            cleanup_dedicated();
            send_error(writer, req_id, is_ab, &err_msg);
            return;
        }
    };

    let status = resp.status().as_u16();
    // 与 fetch(..., { redirect: "error" }) 保持严格等价：禁止静默跟随或放行 3xx 重定向
    if (300..400).contains(&status) {
        cleanup_dedicated();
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
            cleanup_dedicated();
            return;
        }
    }

    let mut reader = resp.body_mut().as_reader();
    let mut chunk_buf = [0u8; 8192];
    loop {
        if abort_handle.is_aborted() {
            cleanup_dedicated();
            send_error(writer, req_id, true, "Aborted");
            return;
        }
        match reader.read(&mut chunk_buf) {
            Ok(0) => {
                // TcpStream::shutdown(Both) 在部分平台上唤醒阻塞 read 返回 Ok(0)，需复核取消标志避免误报正常结束
                if abort_handle.is_aborted() {
                    cleanup_dedicated();
                    send_error(writer, req_id, true, "Aborted");
                    return;
                }
                break;
            }
            Ok(n) => {
                if abort_handle.is_aborted() {
                    cleanup_dedicated();
                    send_error(writer, req_id, true, "Aborted");
                    return;
                }
                let mut pkt = BufBuilder::with_capacity(8 + n);
                pkt.put_u32(req_id);
                pkt.put_bytes(&chunk_buf[..n]);
                if let Ok(mut guard) = writer.lock() {
                    if guard.write_frame(OP_UP_CHUNK, &pkt.into_vec()).is_err() {
                        cleanup_dedicated();
                        return;
                    }
                }
            }
            Err(err) => {
                let is_ab = abort_handle.is_aborted();
                let err_msg = if is_ab {
                    String::from("Aborted")
                } else {
                    err.to_string()
                };
                cleanup_dedicated();
                send_error(writer, req_id, is_ab, &err_msg);
                return;
            }
        }
    }

    cleanup_dedicated();
    let mut end_pkt = BufBuilder::with_capacity(4);
    end_pkt.put_u32(req_id);
    if let Ok(mut guard) = writer.lock() {
        let _ = guard.write_frame(OP_UP_END, &end_pkt.into_vec());
    }
}
