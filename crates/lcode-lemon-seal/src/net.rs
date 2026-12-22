use std::collections::HashMap;
use std::io::{Read, Stdout};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ureq::config::Config;
use ureq::tls::{parse_pem, Certificate, PemItem, RootCerts, TlsConfig};
use ureq::unversioned::resolver::DefaultResolver;
use ureq::unversioned::transport::{ConnectionDetails, Connector, DefaultConnector};
use ureq::{Agent, Proxy};

use crate::crypto::sha256;
use crate::frame::{BufBuilder, EncryptedWriter, OP_UP_CHUNK, OP_UP_END, OP_UP_ERR, OP_UP_HEAD};
use crate::vault::{ExpandedUpstream, UpstreamKind};

// 只读请求可复用连接，限制空闲上限以减少使用已被上游半关闭的连接。
const POOL_MAX_IDLE_AGE: Duration = Duration::from_secs(4);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const SEND_HEADERS_TIMEOUT: Duration = Duration::from_secs(30);
const UNARY_READ_TIMEOUT: Duration = Duration::from_secs(45);
const UNARY_WRITE_TIMEOUT: Duration = Duration::from_secs(60);
const STREAM_HEADERS_TIMEOUT: Duration = Duration::from_secs(45);
// 原因：流式 Attach 原先仅设收头超时且不设单次读超时，代理静默断链后会挂满 CLI 600s 空闲超时。
// 修复依据：为流式 Attach 增设 180s 单次读空闲超时（不限总流时长），既容纳长思考又能在 3 分钟内触发只读重挂。
const STREAM_PER_READ_TIMEOUT: Duration = Duration::from_secs(180);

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
            .timeout_connect(Some(CONNECT_TIMEOUT))
            .max_idle_age(POOL_MAX_IDLE_AGE)
            .tls_config(tls_cfg);

        if !proxy_url.is_empty() {
            let proxy = Proxy::new(proxy_url)
                .map_err(|_| String::from("PRE_SEND: network configuration"))?;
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

fn is_stream_accept(expanded: &ExpandedUpstream) -> bool {
    expanded.headers.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("accept") && (v.contains("ndjson") || v.contains("event-stream"))
    })
}

fn is_isolated_cancellable_request(expanded: &ExpandedUpstream) -> bool {
    // 工具回传与派发都是非幂等写入。短时间空闲也不能保证连接仍可用，复用后断流会导致送达状态未知。
    // 两种写入都使用独立可取消的连接，不通过重试探测连接是否失效。
    matches!(
        expanded.kind,
        UpstreamKind::StreamOrMedia | UpstreamKind::UnaryDispatch | UpstreamKind::UnaryToolReply
    ) || expanded.url.contains("/images/")
        || is_stream_accept(expanded)
}

// TLS 握手和写后断流都可能只返回 UnexpectedEof。只有默认连接器还未交出连接时，
// 才能确定工具回执没有写入。沿用原有代理、证书、握手与取消策略，不在这里重试。
#[derive(Debug, Default)]
struct ToolReplyConnector(DefaultConnector);

impl Connector for ToolReplyConnector {
    type Out = <DefaultConnector as Connector>::Out;

    fn connect(
        &self,
        details: &ConnectionDetails,
        chained: Option<()>,
    ) -> Result<Option<Self::Out>, ureq::Error> {
        self.0.connect(details, chained).map_err(|err| match err {
            ureq::Error::Io(_) | ureq::Error::ConnectProxyFailed(_) => {
                ureq::Error::ConnectionFailed
            }
            _ => err,
        })
    }
}

fn dedicated_agent(config: Config, kind: UpstreamKind) -> Agent {
    if kind == UpstreamKind::UnaryToolReply {
        Agent::with_parts(
            config,
            ToolReplyConnector::default(),
            DefaultResolver::default(),
        )
    } else {
        config.new_agent()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct RequestTransportPolicy {
    send_request: Option<Duration>,
    send_body: Option<Duration>,
    recv_response: Option<Duration>,
    recv_body: Option<Duration>,
    per_read: Option<Duration>,
}

fn resolve_transport_policy(expanded: &ExpandedUpstream) -> RequestTransportPolicy {
    if is_stream_accept(expanded) {
        return RequestTransportPolicy {
            send_request: Some(SEND_HEADERS_TIMEOUT),
            send_body: Some(SEND_HEADERS_TIMEOUT),
            recv_response: Some(STREAM_HEADERS_TIMEOUT),
            recv_body: None,
            per_read: Some(STREAM_PER_READ_TIMEOUT),
        };
    }
    if expanded.kind == UpstreamKind::StreamOrMedia || expanded.url.contains("/images/") {
        return RequestTransportPolicy {
            send_request: None,
            send_body: None,
            recv_response: None,
            recv_body: None,
            per_read: None,
        };
    }
    match expanded.kind {
        UpstreamKind::UnaryDispatch | UpstreamKind::UnaryToolReply => RequestTransportPolicy {
            send_request: Some(SEND_HEADERS_TIMEOUT),
            send_body: Some(UNARY_WRITE_TIMEOUT),
            recv_response: Some(UNARY_WRITE_TIMEOUT),
            recv_body: Some(UNARY_WRITE_TIMEOUT),
            per_read: None,
        },
        UpstreamKind::UnaryRead => RequestTransportPolicy {
            send_request: Some(SEND_HEADERS_TIMEOUT),
            send_body: Some(UNARY_READ_TIMEOUT),
            recv_response: Some(UNARY_READ_TIMEOUT),
            recv_body: Some(UNARY_READ_TIMEOUT),
            per_read: None,
        },
        UpstreamKind::StreamOrMedia => unreachable!(),
    }
}

// 原因：工具回传若在 TCP 建连/DNS 解析等发包前阶段失败，远端从未收到请求字节；
// 若与发包后断流混为一谈，会误把活动回合标为 unconfirmed 并触发 409 冲突。
// 修复依据：仅在发起请求阶段（call_res）对确定性发包前错误附加 PRE_SEND: 前缀，
// 已发包后的响应读取阶段（reader.read）绝不使用该函数。
fn is_guaranteed_pre_send_error(err: &ureq::Error) -> bool {
    matches!(
        err,
        ureq::Error::Timeout(ureq::Timeout::Connect | ureq::Timeout::Resolve)
            | ureq::Error::HostNotFound
            | ureq::Error::ConnectionFailed
            | ureq::Error::InvalidProxyUrl
    )
}

fn format_ureq_error(err: &ureq::Error) -> String {
    if is_guaranteed_pre_send_error(err) {
        format!("PRE_SEND: {err}")
    } else {
        err.to_string()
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
        let dedicated = dedicated_agent(entry.config, expanded.kind);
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

    let policy = resolve_transport_policy(&expanded);
    let is_get = expanded.method.eq_ignore_ascii_case("GET");
    let call_res = if is_get {
        let mut req = agent.get(&expanded.url);
        let mut cfg = req.config();
        if policy.send_request.is_some() {
            cfg = cfg.timeout_send_request(policy.send_request);
        }
        if policy.recv_response.is_some() {
            cfg = cfg.timeout_recv_response(policy.recv_response);
        }
        if policy.recv_body.is_some() {
            cfg = cfg.timeout_recv_body(policy.recv_body);
        }
        if policy.per_read.is_some() {
            cfg = cfg.timeout_per_read(policy.per_read);
        }
        req = cfg.build();
        for (k, v) in &expanded.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let res = req.call();
        expanded.wipe();
        res
    } else {
        let mut req = agent.post(&expanded.url);
        let mut cfg = req.config();
        if policy.send_request.is_some() {
            cfg = cfg.timeout_send_request(policy.send_request);
        }
        if policy.send_body.is_some() {
            cfg = cfg.timeout_send_body(policy.send_body);
        }
        if policy.recv_response.is_some() {
            cfg = cfg.timeout_recv_response(policy.recv_response);
        }
        if policy.recv_body.is_some() {
            cfg = cfg.timeout_recv_body(policy.recv_body);
        }
        if policy.per_read.is_some() {
            cfg = cfg.timeout_per_read(policy.per_read);
        }
        req = cfg.build();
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
                format_ureq_error(&err)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_tool_reply_dropped_during_handshake_is_pre_send() {
        use std::net::TcpListener;
        for (tls, proxy) in [(false, false), (true, true), (true, false)] {
            let server = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = server.local_addr().unwrap();
            let probe = std::thread::spawn(move || {
                let (mut stream, _) = server.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut buf = [0; 4096];
                let mut received = Vec::new();
                loop {
                    let size = stream.read(&mut buf).unwrap();
                    assert_ne!(size, 0);
                    received.extend_from_slice(&buf[..size]);
                    if proxy {
                        if received.ends_with(b"\r\n\r\n") {
                            assert!(received.starts_with(b"CONNECT "));
                            break;
                        }
                    } else if tls {
                        assert_eq!(received[0], 22); // TLS handshake
                        break;
                    }
                    if received.ends_with(b"fixture-reply") {
                        assert!(received.starts_with(b"POST "));
                        break;
                    }
                }
            });
            let proxy_url = if proxy {
                format!("http://{address}")
            } else {
                String::new()
            };
            let config = AgentPool::new().resolve(&proxy_url, &[]).unwrap().config;
            let agent = dedicated_agent(config, UpstreamKind::UnaryToolReply);
            let scheme = if tls { "https" } else { "http" };
            let target = if proxy {
                String::from("https://example.invalid/")
            } else {
                format!("{scheme}://{address}/")
            };
            let err = agent.post(target).send("fixture-reply").unwrap_err();
            probe.join().unwrap();
            assert_eq!(is_guaranteed_pre_send_error(&err), tls, "{err:?}");
        }
    }

    fn sample(kind: UpstreamKind, url: &str, accept: &str) -> ExpandedUpstream {
        ExpandedUpstream {
            url: String::from(url),
            method: String::from("POST"),
            headers: vec![(String::from("Accept"), String::from(accept))],
            body: Vec::new(),
            kind,
        }
    }

    #[test]
    fn isolates_stream_media_and_non_idempotent_writes_but_reuses_read_connections() {
        let dispatch = sample(
            UpstreamKind::UnaryDispatch,
            "https://example.invalid/rpc",
            "application/json",
        );
        assert!(is_isolated_cancellable_request(&dispatch));
        let dispatch_policy = resolve_transport_policy(&dispatch);
        assert_eq!(dispatch_policy.recv_response, Some(UNARY_WRITE_TIMEOUT));
        assert_eq!(dispatch_policy.recv_body, Some(UNARY_WRITE_TIMEOUT));

        let tool_reply = sample(
            UpstreamKind::UnaryToolReply,
            "https://example.invalid/rpc",
            "application/json",
        );
        assert!(is_isolated_cancellable_request(&tool_reply));
        let reply_policy = resolve_transport_policy(&tool_reply);
        assert_eq!(reply_policy, dispatch_policy);
        assert_eq!(reply_policy.send_body, Some(UNARY_WRITE_TIMEOUT));
        let read = sample(
            UpstreamKind::UnaryRead,
            "https://example.invalid/rpc",
            "application/json",
        );
        assert!(!is_isolated_cancellable_request(&read));
        assert_eq!(
            resolve_transport_policy(&read).recv_body,
            Some(UNARY_READ_TIMEOUT)
        );

        let stream = sample(
            UpstreamKind::StreamOrMedia,
            "https://example.invalid/rpc",
            "application/x-ndjson",
        );
        assert!(is_isolated_cancellable_request(&stream));
        let stream_policy = resolve_transport_policy(&stream);
        assert_eq!(stream_policy.recv_response, Some(STREAM_HEADERS_TIMEOUT));
        assert_eq!(stream_policy.recv_body, None);
        assert_eq!(stream_policy.per_read, Some(STREAM_PER_READ_TIMEOUT));

        let media = sample(
            UpstreamKind::StreamOrMedia,
            "https://example.invalid/images/gen",
            "application/json",
        );
        assert!(is_isolated_cancellable_request(&media));
        let media_policy = resolve_transport_policy(&media);
        assert_eq!(media_policy.recv_response, None);
        assert_eq!(media_policy.recv_body, None);
        assert_eq!(media_policy.per_read, None);
    }

    #[test]
    fn marks_only_guaranteed_pre_send_errors_with_prefix() {
        assert!(
            format_ureq_error(&ureq::Error::Timeout(ureq::Timeout::Connect))
                .starts_with("PRE_SEND: ")
        );
        assert!(
            format_ureq_error(&ureq::Error::Timeout(ureq::Timeout::Resolve))
                .starts_with("PRE_SEND: ")
        );
        assert!(format_ureq_error(&ureq::Error::HostNotFound).starts_with("PRE_SEND: "));
        assert!(format_ureq_error(&ureq::Error::ConnectionFailed).starts_with("PRE_SEND: "));
        // 连接器已将建连错误归类。其余阶段的裸 IO 错误不能单凭错误码放行重发。
        assert!(!format_ureq_error(&ureq::Error::Io(std::io::Error::new(
            std::io::ErrorKind::ConnectionRefused,
            "refused"
        )))
        .starts_with("PRE_SEND: "));

        assert!(
            !format_ureq_error(&ureq::Error::Timeout(ureq::Timeout::RecvResponse))
                .starts_with("PRE_SEND: ")
        );
        assert!(
            !format_ureq_error(&ureq::Error::Timeout(ureq::Timeout::SendBody))
                .starts_with("PRE_SEND: ")
        );
        assert!(!format_ureq_error(&ureq::Error::Io(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "eof"
        )))
        .starts_with("PRE_SEND: "));
        assert!(!format_ureq_error(&ureq::Error::Io(std::io::Error::new(
            std::io::ErrorKind::ConnectionReset,
            "reset"
        )))
        .starts_with("PRE_SEND: "));
    }
}
