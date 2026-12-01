const MAX_FRAME = 16_384;
const MAX_PENDING = 8;
const WALLET = /^[48][1-9A-HJ-NP-Za-km-z]{94}$/;

export function relayConfig(env) {
    const port = Number(env.XMR_POOL_PORT);
    if (!WALLET.test(env.XMR_WALLET || '') || !/^[a-z0-9.-]+$/i.test(env.XMR_POOL_HOST || '') ||
        !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { wallet: env.XMR_WALLET, hostname: env.XMR_POOL_HOST, port };
}

export function authorize(request, origin) {
    const url = new URL(request.url);
    if (url.pathname !== '/xmr' || url.search) return 404;
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return 426;
    if (!origin || request.headers.get('Origin') !== origin) return 403;
    return 101;
}

export function bridge(ws, connectPool, config) {
    let socket, writer, sessionId;
    let closed = false, pending = 0, jobs = [];
    const submissions = new Set();
    let writes = Promise.resolve();
    let tokens = 16, refillAt = Date.now();
    const encoder = new TextEncoder();
    const loginTimeout = setTimeout(() => close(1013, 'Pool login timeout'), 12_000);

    function close(code, reason) {
        if (closed) return;
        closed = true;
        clearTimeout(loginTimeout);
        if (socket) socket.close().catch(() => {});
        if (ws.readyState === 1 || ws.readyState === 2) ws.close(code, reason);
    }

    async function readPool() {
        const reader = socket.readable.getReader();
        const decoder = new TextDecoder();
        let tail = '';
        try {
            while (!closed) {
                await socket.opened;
                if (closed) break;
                const { done, value } = await reader.read();
                if (done || closed) break;
                tail += decoder.decode(value, { stream: true });
                const lines = tail.split('\n');
                tail = lines.pop();
                if (tail.length > MAX_FRAME) throw new Error('Oversize response');
                for (const line of lines) {
                    if (!line.trim()) continue;
                    if (line.length > MAX_FRAME) throw new Error('Oversize response');
                    const msg = JSON.parse(line);
                    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new Error('Invalid response');
                    if (msg.id === 1 && sessionId === undefined) {
                        clearTimeout(loginTimeout);
                        const id = msg.result?.id;
                        if ((typeof id === 'string' && id) || Number.isSafeInteger(id)) sessionId = id;
                    }
                    const job = msg.id === 1 ? msg.result?.job : msg.method === 'job' ? msg.params : null;
                    if (job && typeof job.job_id === 'string') jobs = [job.job_id, ...jobs].slice(0, 8);
                    if (submissions.delete(msg.id) && !msg.error && msg.result !== true && msg.result?.status !== 'OK') {
                        ws.send(JSON.stringify({ id: msg.id, jsonrpc: '2.0', error: { code: -1, message: 'Unconfirmed share' } }));
                    } else {
                        ws.send(line);
                    }
                    if (msg.id === 1 && sessionId === undefined) return close(1008, 'Pool login rejected');
                }
            }
        } catch {
            // Report a generic transport failure without exposing upstream details.
        } finally {
            reader.releaseLock();
            close(1013, 'Pool disconnected');
        }
    }

    function write(message) {
        if (++pending > MAX_PENDING) return close(1008, 'Too many pending writes');
        writes = writes.then(async () => {
            await socket.opened;
            if (!closed) await writer.write(encoder.encode(`${JSON.stringify(message)}\n`));
        }).catch(() => close(1013, 'Pool write failed')).finally(() => { pending--; });
    }

    ws.addEventListener('close', () => close(1000, 'Client disconnected'));
    ws.addEventListener('error', () => close(1011, 'WebSocket error'));
    ws.addEventListener('message', ({ data }) => {
        if (closed) return;
        const now = Date.now();
        tokens = Math.min(16, tokens + (now - refillAt) / 250);
        refillAt = now;
        if (--tokens < 0 || typeof data !== 'string' || data.length > MAX_FRAME) return close(1008, 'Invalid frame');
        let msg;
        try { msg = JSON.parse(data); }
        catch { return close(1008, 'Invalid JSON'); }
        if (!Number.isSafeInteger(msg?.id) || msg.id < 1 || msg.jsonrpc !== '2.0') return close(1008, 'Invalid request');
        const { id, method, params } = msg;
        if (!socket) {
            if (id !== 1 || method !== 'login' || params?.login !== config.wallet) return close(1008, 'Invalid login');
            try {
                socket = connectPool({ hostname: config.hostname, port: config.port }, { secureTransport: 'on' });
                socket.closed.catch(() => close(1013, 'Pool connection failed'));
                writer = socket.writable.getWriter();
                const worker = `b4mboo-web-${crypto.randomUUID().slice(0, 8)}`;
                write({ id, jsonrpc: '2.0', method, params: { login: config.wallet, pass: worker, rigid: worker,
                    agent: 'b4mboo-web/1', algo: ['rx/0'] } });
                void readPool();
            } catch {
                close(1013, 'Pool connection failed');
            }
            return;
        }
        if (sessionId === undefined || params?.id !== sessionId || id === 1 || submissions.has(id)) {
            return close(1008, 'Invalid session');
        }
        if (method === 'keepalived') {
            write({ id, jsonrpc: '2.0', method, params: { id: sessionId } });
        } else if (method === 'submit' && typeof params.job_id === 'string' &&
            typeof params.nonce === 'string' && /^[0-9a-f]{8}$/i.test(params.nonce) &&
            typeof params.result === 'string' && /^[0-9a-f]{64}$/i.test(params.result)) {
            if (!jobs.includes(params.job_id)) {
                ws.send(JSON.stringify({ id, jsonrpc: '2.0', error: { code: -1, message: 'Stale job' } }));
                return;
            }
            if (submissions.size >= 32) return close(1008, 'Too many unconfirmed shares');
            submissions.add(id);
            write({ id, jsonrpc: '2.0', method, params: { id: sessionId, job_id: params.job_id,
                nonce: params.nonce, result: params.result } });
        } else {
            close(1008, 'Invalid request');
        }
    });
}
