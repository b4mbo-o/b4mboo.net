# b4mboo.net

![HTML5](https://img.shields.io/badge/html5-%23E34F26.svg?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/css3-%231572B6.svg?style=for-the-badge&logo=css3&logoColor=white)
![JavaScript](https://img.shields.io/badge/javascript-%23323330.svg?style=for-the-badge&logo=javascript&logoColor=%23F7DF1E)
![License](https://img.shields.io/badge/license-MIT-green?style=for-the-badge)

**My Personal Portfolio / Digital Hub** Web Engineer / Digital Creator / Idol Otaku

> **Concept:** Dark Tech Zen (Modern Organic × Cyber Bamboo)

## 🎍 Overview
**b4mboo.net** は、私の制作物やツールを集約したポートフォリオサイトです。
「和（竹）」の静けさと、現代的なWebデザイン（Tech）を融合させた **"Dark Tech Zen"** をテーマに構築しています。

フレームワークを使用せず、軽量かつ高速な Vanilla HTML/CSS/JS で構成されており、メンテナンス性とパフォーマンスを重視しています。

## ✨ Features

- **Design**:
  - 漆黒の背景に浮かぶ「竹」のシルエットとネオングリーンのアクセント。
  - マウス操作に追従するカスタムカーソルと、3Dチルトエフェクト付きのカードUI。
  - **Dark / Light Mode Switcher**: 気分に合わせてテーマを切り替え可能（設定はローカルストレージに保存）。

- **Security Gate**:
  - 特定のプライベートツール（eSIM, povo, Dev）へのアクセスを制限。
  - 簡易的なパスワード認証ゲート機能をJavaScriptで実装（平文保存による軽量実装）。

- **Responsive**:
  - PC、タブレット、スマートフォン、あらゆるデバイスで最適化されたレイアウト。

## 📂 File Structure

```text
b4mboo.net/
├── index.html  # Main structure & Content
├── style.css   # Styling (Variables, Dark/Light themes, Animations)
├── main.js     # Logic (Theme toggle, Password gate, Interactions)
└── README.md   # Documentation
```

## 🚀 Deployment

### Donate mining

`donate.html` supports opt-in Monero (XMR) CPU mining via RandomX and Quantus
(QTC) GPU mining via WebGPU. No wallet secret or private API key is used.
Changing modes requires fresh consent. Stop, revoking consent, hiding the tab
and leaving the page terminate mining, including during initialization. Neither
engine automatically falls back to the other. The previous CoinIMP integration
is in Git history (`7786d32`).

#### Enable Monero

The browser bundle is vendored in `assets/randomx/` from
[RandomX-bonanza v0.3.0](https://github.com/aa022/RandomX-bonanza/releases/tag/v0.3.0),
commit `0ef612f262f41297e4dd8bff8cf98379f397b03f`, with the upstream manifests
and licenses. The website loads it only after the visitor's opt-in.

The VPS relay is in `xmr-relay/`. Its `config.json` fixes the supplied public
wallet and HashVault endpoint (`pool.hashvault.pro:443`). It binds only
`127.0.0.1:8789`; Nginx exposes it at `wss://xmr.b4mboo.net/xmr`. The relay forwards
Stratum requests and never runs a mining engine. No wallet secrets are needed.
The static site stays on GitHub Pages. Its CPU mode becomes usable once the
VPS WebSocket route is published and updated site files are pushed to the
Pages publishing branch. The existing GPU integration is independent.

HashVault uses a self-signed certificate whose CN is `HashVault`, not the
endpoint hostname. `pinned-tls.mjs` authenticates the exact DER certificate
against SHA-256 `420c7850e09b7c0bdcf748a7da9eb3647daf8515718f36d9ccfdd6b9ff834b14`
before sending any login or share. This matches HashVault's published
[`tls_fingerprint`](https://hashvault.pro/conceal/getting-started)
(`SHA256:Qgx4UOCbfAvc90in2p6zZH2vhRVxjzbZzP3Wuf+DSxQ=`), also observed
in a TLS-only check on 2026-12-01. A pin mismatch stops the connection; confirm
a changed certificate independently with the pool before changing the pin.
The older Cloudflare adapter is retained but is not the HashVault deployment path.

See [xmr-relay/README.md](xmr-relay/README.md) for the prepared service, Nginx
configuration and deployment commands. Install the relay's sole runtime
dependency with `npm ci --prefix xmr-relay --ignore-scripts` before running
`node --test tests/*.test.mjs`. The static site does not use npm at runtime.

If XMRig's `pools[].user` is your own public Monero wallet address, use that
same address (standard or pool-supported subaddress). A pool login is not
always an address. Check the checksum in your wallet before publishing it.
Balances at different pools are not combined just because the address matches.

The CPU settings are thread limits, not CPU utilization limits. Light mode
uses at most four threads and about 300 MiB per thread, subject to the engine's
memory budget. Full power enables a roughly 2.5 GiB shared dataset only when
the page is cross-origin isolated and reported RAM is not below 8 GB; otherwise
it uses light mode. The current GitHub Pages deployment uses light mode;
setting headers on the VPS relay does not isolate a page served by Pages.
Full mode requires COOP/COEP headers on the actual page origin and is not
enabled by this relay deployment. XMR statistics come from the
RandomX engine; confirmed shares are not equivalent to a payout. The repository
tests use a mock engine and pool and do not submit any live shares.

#### Quantus GPU

GPU mode needs HTTPS (localhost also works) and a working WebGPU adapter.
The work-time slider inserts pauses below 100%; at 100% there is no intentional
pause. It is not a hardware utilization or power limit. Complete dispatches adapt
toward 80ms at 100% and 30ms below 100%, up to 16,777,216 nonces (also bounded
by device limits). Optional GPU timestamp queries separate kernel time from
CPU/readback latency; unsupported devices fall back to wall time. Buffers and
the header/high-nonce midstate are reused. Early exits don't drive size estimates
and don't pause mining for a main-thread restart. The selected GPU, actual batch
size, GPU time (when available) and total dispatch time are displayed.
GPU initialization checks a known-answer vector and
each found share is independently verified before submission. Displayed GPU
hash counts are lower bounds because an early-exit dispatch does not expose
its exact hash count. Accepted shares are reported only after pool confirmation.
Accepted shares do not mean a payout: this PPLNS pool credits block rewards by
difficulty-weighted work in its rolling window, then pays balances above its
threshold. Read-only inspection of the configured address found accepted shares
but no credited or paid balance on 2026-10-28. Payout is not verified. The
agent's execution tests use a mocked pool and a software WebGPU adapter; no live
shares are submitted by tests. An upgrade-only connection also accepted the
site's Origin. Pool availability and payout conditions remain third-party dependencies.

The unmodified shader in `assets/quantus/mining.wgsl` and the constants/reference
algorithm in `quantus-pow.js` come from
[Quantus-Network/quantus-miner](https://github.com/Quantus-Network/quantus-miner/tree/8e2d27219c93567fca67bf049f52882f6c87df35)
(Apache-2.0, license in `assets/quantus/LICENSE`). The browser worker and pool
controller are implemented locally; the pool website's scripts are not copied.

Offline validation: `node --test tests/*.test.mjs` and
`node --check donate.js`, `node --check quantus-gpu-worker.js`,
`node --check quantus-pow.js`, `node --check main.js`, and
`node --check xmr-relay/worker.mjs`.

サイト本体はGitHub Pagesで配信します。Pagesの公開元ブランチに静的ファイルを
コミット・pushして反映します。`CNAME` はそのまま維持します。
`xmr-relay/` のNodeサーバーはGitHub Pagesでは実行されないため、このVPSの
systemdサービスとして別に運用します。フロントをpushするだけでは中継は
公開されません。

## 👤 Author

**b4mboo**

- Twitter: [@b4mbo_o](https://twitter.com/b4mbo_o)
- Instagram: [@b4mbo._.o](https://instagram.com/b4mbo._.o)
- GitHub: [@b4mbo-o](https://github.com/b4mbo-o)

---
&copy; 2025 b4mboo.net
