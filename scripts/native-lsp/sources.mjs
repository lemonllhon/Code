// GitHub Release asset.digest (sha256), ordered by the Node target, not the build host.
const phpantom = {
  "win32-x64": "9b5b93400171881517a36dc34ac330db733399a6faaec7e88eec18d3189d11bd",
  "win32-arm64": "d6c1b8fedca8cb01f8128f863ed5eed2abd2b8b6f00c537ab518ef74c59ace73",
  "darwin-x64": "6f66e490f41b2d013b3aba0abe60d5909af1a83f10417dc253a0dfbaebab7866",
  "darwin-arm64": "7ce64bbb0aea4e421cbc055f1b5b0cde36eaeb0ccb14da235f136447d29c6b70",
  "linux-x64": "f374e72ebd51d5e991bb0e7e395ec3a49b3dc75f101e69e4743f908515e9d7e7",
  "linux-arm64": "888633fd40b9af4709338af7cc76a34e9096f4259812cd24911109af1d068c5f",
};
const rustAnalyzer = {
  "win32-x64": "d64c934956b50792f121edc8286c1995c8d54ab127de6c061b6e5ded99a18fe5",
  "win32-arm64": "ed287da3d07b72e8ae608b7f9998e2628ff3ac0beadbc8cc6aa6184ee9129f11",
  "darwin-x64": "18a5a622ff6f14b01660d82636b5ea8fd65347099c0dddd10cf6876589c043da",
  "darwin-arm64": "47d30cff7d3437433e55f182fa60f44a5a71ae7133c177617140a59202adf2ae",
  "linux-x64": "d31e5f520870877b137d24ea24bc6764d4bc901758b95d84bbd2c5292da8bb9f",
  "linux-arm64": "11f90183ce911c8f9485dd9edfefe56e8cba51fd5e92fef58b06f7c0ddaac174",
};

const llvm = "23.1.0";
const clangdZip = {
  win32: ["windows", "23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810"],
  darwin: ["mac", "1082e6638223b785ca2daf0939f13afcd0bb95c84ee9a4bbaff4745365159253"],
  linux: ["linux", "e53b1a96196095faedb7642cf64964f7fb9ad4a0c1f00dd2c172a3d9dcbafdfd"],
};
const llvmArm = {
  "win32-arm64": [
    `clang+llvm-${llvm}-aarch64-pc-windows-msvc`,
    "caec9387c7925f61de5f53ced0ccf3a9ab9effbe200ea67787f52aa188471cf8",
  ],
  "linux-arm64": [
    `LLVM-${llvm}-Linux-ARM64`,
    "cfb31bfc713ef453248bf5bd026312f838ad6c52c25623e987cb6a340f3050d4",
  ],
};

function release(repo, version, filename) {
  return `https://github.com/${repo}/releases/download/${version}/${encodeURIComponent(filename)}`;
}

function notice(repo, tag, path, digest, name = path) {
  return { name, source: `https://raw.githubusercontent.com/${repo}/${tag}/${path}`, digest };
}

// 发行输入覆盖全部目标，相同许可原文只登记一次。
export function nativeNoticeInputs() {
  const inputs = new Map();
  for (const target of Object.keys(phpantom)) {
    for (const { notices } of sourcesFor(target)) {
      for (const item of notices) inputs.set(item.digest, item);
    }
  }
  return inputs.values();
}

export function sourcesFor(target) {
  if (typeof target !== "string" || !Object.hasOwn(phpantom, target)) {
    throw new Error(`Unsupported native LSP target: ${target}`);
  }
  const [platform, arch] = target.split("-");
  const os = { win32: "pc-windows-msvc", darwin: "apple-darwin", linux: "unknown-linux-gnu" }[
    platform
  ];
  const triple = `${arch === "arm64" ? "aarch64" : "x86_64"}-${os}`;
  const exe = platform === "win32" ? ".exe" : "";
  const php = "1.1.0";
  const rust = "2026-12-07";
  const go = "v0.25.0";
  const [zipOS, zipHash] = clangdZip[platform];
  const [llvmFolder, llvmHash] = llvmArm[target] ?? [];
  return [
    {
      id: "phpantom",
      entry: `phpantom_lsp${exe}`,
      version: php,
      license: "MIT",
      source: release(
        "PHPantom-dev/phpantom_lsp",
        php,
        `phpantom_lsp-${triple}.${exe ? "zip" : "tar.gz"}`,
      ),
      digest: phpantom[target],
      notices: [
        notice(
          "PHPantom-dev/phpantom_lsp",
          php,
          "LICENSE",
          "0558c8ee80c9eacd4168299a3e6479b65287353a691a107a8681575f0b038dca",
        ),
      ],
    },
    {
      id: "rust-analyzer",
      entry: `rust-analyzer${exe}`,
      version: rust,
      license: "MIT OR Apache-2.0",
      source: release(
        "rust-lang/rust-analyzer",
        rust,
        `rust-analyzer-${triple}.${exe ? "zip" : "gz"}`,
      ),
      digest: rustAnalyzer[target],
      notices: [
        notice(
          "rust-lang/rust-analyzer",
          rust,
          "LICENSE-MIT",
          "23f18e03dc49df91622fe2a76176497404e46ced8a715d9d2b67a7446571cca3",
        ),
        notice(
          "rust-lang/rust-analyzer",
          rust,
          "LICENSE-APACHE",
          "62c7a1e35f56406896d7aa7ca52d0cc0d272ac022b5d2796e7d6905db8a3636a",
        ),
      ],
    },
    {
      id: "gopls",
      entry: `gopls${exe}`,
      version: go,
      license: "BSD-3-Clause",
      source: `https://proxy.golang.org/golang.org/x/tools/gopls/@v/${go}.zip`,
      digest: "h1:BF5h3/yaq+++w+mMRlp1Iggdt7sgCRrCIXoWAcgises=",
      modDigest: "h1:u+jgh/rTJs1RUQ3krhH9aqkLaPI1+y5bsj15DDoRWPc=",
      notices: [],
    },
    {
      id: "clangd",
      entry: `bin/clangd${exe}`,
      version: llvm,
      license: "Apache-2.0 WITH LLVM-exception",
      source: llvmFolder
        ? release("llvm/llvm-project", `llvmorg-${llvm}`, `${llvmFolder}.tar.xz`)
        : release("clangd/clangd", llvm, `clangd-${zipOS}-${llvm}.zip`),
      digest: llvmHash ?? zipHash,
      folder: llvmFolder ?? `clangd_${llvm}`,
      include: `lib/clang/${llvm.split(".")[0]}/include`,
      notices: [
        notice(
          "llvm/llvm-project",
          `llvmorg-${llvm}`,
          "llvm/LICENSE.TXT",
          "8d85c1057d742e597985c7d4e6320b015a9139385cff4cbae06ffc0ebe89afee",
          "LICENSE.TXT",
        ),
        notice(
          "llvm/llvm-project",
          `llvmorg-${llvm}`,
          "clang/LICENSE.TXT",
          "ebcd9bbf783a73d05c53ba4d586b8d5813dcdf3bbec50265860ccc885e606f47",
          "LICENSE-CLANG.TXT",
        ),
      ],
    },
  ];
}
