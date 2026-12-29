/**
 * 与仓库根目录 `docker/voice/compose.yml` 保持逐行一致的部署模板快照，
 * 供「设置 → 配置 → 语音输入 → 查看 Docker Compose」展示与复制。
 */
export const VOICE_FUNASR_COMPOSE_FILE_PATH = "docker/voice/compose.yml";
export const VOICE_FUNASR_DEFAULT_ENDPOINT = "ws://127.0.0.1:10096";

export const VOICE_FUNASR_DOCKER_COMPOSE_YML = `# FunASR 2pass, Linux x86-64 CPU. Keep this unauthenticated endpoint private.
# Same machine: ws://127.0.0.1:10096
# For a trusted LAN set VOICE_BIND_IP to the Docker host's private IP in .env.
services:
  funasr:
    image: registry.cn-hangzhou.aliyuncs.com/funasr_repo/funasr:funasr-runtime-sdk-online-cpu-0.1.13
    platform: linux/amd64
    restart: unless-stopped
    init: true
    ports:
      - "\${VOICE_BIND_IP:-127.0.0.1}:\${VOICE_PORT:-10096}:10095"
    volumes:
      - voice-models:/workspace/models
    working_dir: /workspace/FunASR/runtime
    # The image's helper backgrounds the server. Run the binary in the foreground.
    entrypoint: ["/bin/bash", "-ec"]
    command:
      - |
        touch /workspace/models/hotwords.txt
        cd websocket/build/bin
        exec ./funasr-wss-server-2pass \\
          --download-model-dir /workspace/models \\
          --vad-dir damo/speech_fsmn_vad_zh-cn-16k-common-onnx \\
          --model-dir damo/speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-onnx \\
          --online-model-dir damo/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online-onnx \\
          --punc-dir damo/punc_ct-transformer_zh-cn-common-vad_realtime-vocab272727-onnx \\
          --lm-dir damo/speech_ngram_lm_zh-cn-ai-wesp-fst \\
          --itn-dir thuduj12/fst_itn_zh \\
          --hotword /workspace/models/hotwords.txt \\
          --decoder-thread-num 2 --model-thread-num 1 --io-thread-num 1 \\
          --port 10095 --certfile "" --keyfile ""
    healthcheck:
      test: ["CMD", "/bin/bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/10095"]
      interval: 30s
      timeout: 5s
      retries: 4
      start_period: 5m
volumes:
  voice-models:`;
