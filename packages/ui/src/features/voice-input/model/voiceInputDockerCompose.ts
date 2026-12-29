/**
 * 与仓库根目录 `docker/voice/compose.yml` 保持逐行一致的部署模板快照，
 * 供「设置 → 配置 → 语音输入 → 查看 Docker Compose」展示与复制。
 */
export const VOICE_FUNASR_COMPOSE_FILE_PATH = "docker/voice/compose.yml";
export const VOICE_FUNASR_DEFAULT_ENDPOINT = "ws://127.0.0.1:10096";

export const VOICE_FUNASR_DOCKER_COMPOSE_YML = `# FunASR CPU / Linux amd64. Private network only, no authentication.
x-runtime: &runtime
  image: registry.cn-hangzhou.aliyuncs.com/funasr_repo/funasr:funasr-runtime-sdk-online-cpu-0.1.13
  platform: linux/amd64
services:
  prepare:
    <<: *runtime
    volumes:
      - ./models:/workspace/models
    entrypoint: ["python", "-u", "-c"]
    command:
      - |
        import hashlib, pathlib, urllib.request
        root = pathlib.Path('/workspace/models')
        files = """\\
        vad iic/speech_fsmn_vad_zh-cn-16k-common-onnx v2.0.4 am.mvn 6820fef9687708c4fc3fab2530179c8fcea6262daa25514380056cd8f6eb1754
        vad iic/speech_fsmn_vad_zh-cn-16k-common-onnx v2.0.4 config.yaml 486861ca26ddb79081663b6179cb204c6bfae71c52f04aafc48a9e9d8dde1e93
        vad iic/speech_fsmn_vad_zh-cn-16k-common-onnx v2.0.4 model_quant.onnx 5289eb2aa3c9af2d7a4284bcfa7c3ceb81d360814ed4203239b6c5d0569da8a1
        online iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online-onnx v2.0.5 am.mvn 29b3c740a2c0cfc6b308126d31d7f265fa2be74f3bb095cd2f143ea970896ae5
        online iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online-onnx v2.0.5 config.yaml 35e6bf41f8c7eaf9a0f787af7fdc8fc5ed75fa8009ade7d3c2f3ef5bce20c648
        online iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online-onnx v2.0.5 decoder_quant.onnx 873d21ee80c7345bfc27944b843699fe16bba021fd020747d38aef2dfc103681
        online iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online-onnx v2.0.5 model_quant.onnx dd4121cf45102018c26f9256f0b862df416edfcd06b0863ef4ce378a63c7d5e2
        online iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online-onnx v2.0.5 tokens.json 2b20c2b12572d682afff84ce1c8d560f67b8b32a4c1f21567411d141ed352127
        offline iic/speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-onnx v2.0.5 am.mvn 29b3c740a2c0cfc6b308126d31d7f265fa2be74f3bb095cd2f143ea970896ae5
        offline iic/speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-onnx v2.0.5 config.yaml 4f35265cc3c6dd906a2668b62847183e441310d82df6438bace9b8f6dab3bf7d
        offline iic/speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-onnx v2.0.5 model_quant.onnx 80fa5c8a87f5ae77ea2dc233ad220b9415343c8681d538e59f019f2acc837694
        offline iic/speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-onnx v2.0.5 tokens.json 2b20c2b12572d682afff84ce1c8d560f67b8b32a4c1f21567411d141ed352127
        punc iic/punc_ct-transformer_zh-cn-common-vad_realtime-vocab272727-onnx v2.0.5 config.yaml 4b57cf5d7a3310937ac2d73aa0ea89770e022d62c99dcf3e247f7dbeb0b0260d
        punc iic/punc_ct-transformer_zh-cn-common-vad_realtime-vocab272727-onnx v2.0.5 model_quant.onnx a167b716ac5ade229b45c0e5c8fafc935cf65abda8b37597c781332ec2970a89
        punc iic/punc_ct-transformer_zh-cn-common-vad_realtime-vocab272727-onnx v2.0.5 tokens.json c960ab87bccea4aa15cf49a59f71973c2c330b46668048cd8da253749ec71ee3
        lm iic/speech_ngram_lm_zh-cn-ai-wesp-fst master TLG.fst f937e86872f4ddbf264feba7a7720b30331b189a0ae1749665520f04a08421b9
        lm iic/speech_ngram_lm_zh-cn-ai-wesp-fst master config.yaml eabc0b6e01f5fe70ef4eb5e662a37d0a1f21615241a3f3ec2139d138559f3ae2
        lm iic/speech_ngram_lm_zh-cn-ai-wesp-fst master lexicon.txt f31ff443907bbbe4b96914375b9be133dca6e384207ce84cd3ebe7e2830fdaee
        itn thuduj12/fst_itn_zh master zh_itn_tagger.fst b6e7f892c1fd1b313ea94215d529160c237b2d575b2b98969ed5ca0c10ff7300
        itn thuduj12/fst_itn_zh master zh_itn_verbalizer.fst de9d39002de8d73e97e3740d98d037c4aa8f421881a62baa3f0e022add994a34
        """
        def digest(path):
            h = hashlib.sha256()
            with path.open('rb') as f:
                for part in iter(lambda: f.read(1024 * 1024), b''):
                    h.update(part)
            return h.hexdigest()
        for line in files.splitlines():
            if not line.strip():
                continue
            folder, repo, revision, name, expected = line.split()
            target = root / folder / name
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists() and digest(target) == expected:
                continue
            print("Fetching", folder, name)
            tmp = target.with_suffix(target.suffix + '.part')
            url = 'https://modelscope.cn/models/{}/resolve/{}/{}'.format(repo, revision, name)
            with urllib.request.urlopen(url, timeout=90) as response, tmp.open('wb') as f:
                for part in iter(lambda: response.read(1024 * 1024), b''):
                    f.write(part)
            if digest(tmp) != expected:
                raise RuntimeError('Checksum failed for ' + name)
            tmp.replace(target)
        (root / 'hotwords.txt').touch()
  funasr:
    <<: *runtime
    depends_on:
      prepare:
        condition: service_completed_successfully
    restart: unless-stopped
    init: true
    ports:
      - "\${VOICE_BIND_IP:-127.0.0.1}:\${VOICE_PORT:-10096}:10095"
    volumes:
      - ./models:/workspace/models:ro
    working_dir: /workspace/FunASR/runtime/websocket/build/bin
    entrypoint: ["./funasr-wss-server-2pass"]
    command:
      - --download-model-dir
      - /workspace/models
      - --vad-dir
      - /workspace/models/vad
      - --model-dir
      - /workspace/models/offline
      - --online-model-dir
      - /workspace/models/online
      - --punc-dir
      - /workspace/models/punc
      - --lm-dir
      - /workspace/models/lm
      - --itn-dir
      - /workspace/models/itn
      - --hotword
      - /workspace/models/hotwords.txt
      - --decoder-thread-num
      - "2"
      - --model-thread-num
      - "1"
      - --io-thread-num
      - "1"
      - --port
      - "10095"
      - --certfile
      - ""
      - --keyfile
      - ""
    healthcheck:
      test:
        [
          "CMD",
          "python",
          "-c",
          "from websockets.sync.client import connect; connect('ws://127.0.0.1:10095/', open_timeout=2, close_timeout=1).close()",
        ]
      interval: 30s
      timeout: 5s
      retries: 4
      start_period: 5m
    logging:
      driver: local
      options:
        max-size: "10m"
        max-file: "3"`;
