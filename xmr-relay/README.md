# VPS XMR relay

Browser RandomX workers → `wss://xmr.b4mboo.net/xmr` → this VPS's Nginx →
`127.0.0.1:8789` → pinned TLS → HashVault.

This process forwards jobs and results. It does not mine on the VPS, install
a wallet, or access a wallet secret. `config.json` contains only public values.
The browser bundle lives in `../assets/randomx/`, including the upstream licenses.

The Node relay uses one dependency (`ws`, pinned in `package-lock.json`), which
is isolated from the dependency-free static website. Node 22+ is required.
The prepared service uses this VPS's Node 24 executable.

## Validation without deployment

From `/home/ubuntu/main-web`:

```sh
npm ci --prefix xmr-relay --ignore-scripts
node --check xmr-relay/server.mjs
node --test tests/*.test.mjs
```

Tests use local mock Stratum and self-signed TLS servers. They verify the
certificate before any wallet data is sent, reject the wrong Origin/wallet,
limit concurrent clients, and disconnect upstream when the browser stops.
Health requests (`GET /healthz` on loopback) do not connect to HashVault.

## Prepared production configuration

`xmr.b4mboo.net.nginx` is a dedicated HTTPS vhost for the VPS relay. It uses
its own certificate and includes `nginx.conf`, which reuses the common and
WebSocket proxy snippets. Nginx terminates public HTTPS and overwrites
`X-Real-IP`. The `/xmr` route forwards WebSocket connections. Other HTTPS paths
redirect to `https://b4mboo.net/donate.html`.

`xmr.b4mboo.net.http.nginx` is a bootstrap vhost for the first ACME webroot
challenge. It serves only `/.well-known/acme-challenge/` from
`/var/lib/letsencrypt`. The public domain must point to this VPS before requesting
the certificate. The final HTTP vhost retains that challenge location and
redirects other HTTP requests to HTTPS.

The static site and browser WASM assets stay on GitHub Pages at `b4mboo.net`.
The allowed WebSocket Origin is `https://b4mboo.net`, while `publicUrl` is
`wss://xmr.b4mboo.net/xmr`. Browsers do not require a CORS header for WebSocket
handshakes, but the relay checks the Origin explicitly. The page uses light
mode when `crossOriginIsolated` is false. On GitHub Pages, the Donate page uses
a service worker scoped to `/donate.html` to add COOP and COEP headers to its
navigation response. It reloads once after activation so supported browsers
can share the RandomX dataset in Full power mode.

The relay limits total clients to 16, clients per IP to 2, and accepted
connection attempts per IP to 12/minute. It pins the wallet and pool, rejects
query-string routing, limits message sizes and RPC rate, and closes stale
clients. Origin checks alone are not authentication. Review capacity and pool
policy before increasing limits: HashVault requires an aggregating Stratum
proxy when operating many workers. This relay uses one pool connection per
browser and is not an aggregating proxy.

The fingerprint is verified against the peer's public DER certificate before
any Stratum bytes are written. The connection remains TLS encrypted. Never
remove the pin check to work around a rotation; confirm a new pin with HashVault.

## Deployment

The service runs on this VPS. Site changes are published through GitHub Pages;
the relay is published separately through the dedicated `xmr.b4mboo.net` vhost.
These commands require explicit deployment authorization and are not run by tests.

1. Ensure the DNS record for `xmr.b4mboo.net` points to this VPS, and verify the
   existing `/etc/nginx/snippets/proxy-common.conf` and `proxy-websocket.conf`
   match the repository's snippets. Install the HTTP bootstrap and service:

   ```sh
   sudo install -d /var/lib/letsencrypt/.well-known/acme-challenge
   sudo install -m 644 xmr-relay/xmr.b4mboo.net.http.nginx /etc/nginx/sites-available/xmr.b4mboo.net
   sudo ln -s /etc/nginx/sites-available/xmr.b4mboo.net /etc/nginx/sites-enabled/xmr.b4mboo.net
   sudo nginx -t
   sudo systemctl reload nginx
   sudo certbot certonly --webroot -w /var/lib/letsencrypt -d xmr.b4mboo.net --non-interactive --agree-tos
   sudo install -m 644 xmr-relay/b4mboo-xmr-relay.service /etc/systemd/system/b4mboo-xmr-relay.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now b4mboo-xmr-relay
   ```

2. Install the final HTTPS vhost:

   ```sh
   sudo install -m 644 xmr-relay/nginx.conf /etc/nginx/snippets/b4mboo-xmr.conf
   sudo install -m 644 xmr-relay/xmr.b4mboo.net.nginx /etc/nginx/sites-available/xmr.b4mboo.net
   sudo install -m 755 xmr-relay/certbot-reload-nginx.sh /etc/letsencrypt/renewal-hooks/deploy/reload-nginx-xmr
   sudo nginx -t
   sudo systemctl reload nginx
   ```

3. Commit/push the site changes to the GitHub Pages publishing branch (currently
   `main`), including `donate.html`, `donate.js`, changed GPU modules and all
   `assets/randomx/` files with their licenses. Keep `CNAME` unchanged. Do not
   copy the static site into a VPS document root.
4. Check loopback health and the public WebSocket upgrade, verify the Pages
   deployment completed and WASM files have the correct MIME type, then perform
   a visitor opt-in test. An accepted share confirms delivery to HashVault;
   balance and payout are separate checks in its dashboard.

For certificate renewals, retain the HTTP ACME challenge location; the supplied
Certbot deploy hook reloads Nginx after this certificate renews. Do not overwrite an already
installed vhost blindly; compare and back it up before subsequent changes.

The service reads code directly from `/home/ubuntu/main-web/xmr-relay`, runs as
`ubuntu`, and has a 192 MiB memory limit. Adjust its absolute paths if relocating
the repository or upgrading Node. Keep port 8789 bound to loopback; Nginx is
the public ingress. Disable only this vhost and stop/disable this service to roll back the relay;
other sites keep their existing configurations.
