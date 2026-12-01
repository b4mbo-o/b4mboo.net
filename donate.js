function initDonate() {
    const RANDOMX_BUNDLE = './assets/randomx/embed.js?v=3';
    const PAYOUT = 'qznZa3n4ZzrWfuhEhuQ7AJXBD44Vb3fdp1NNrTfBpKnSyDPvk';
    const POOL = 'wss://www.quantusminer.com/ws';
    const $ = id => document.getElementById(id);
    const consent = $('miner-consent');
    const mode = $('mining-mode');
    const startBtn = $('start-miner');
    const stopBtn = $('stop-miner');
    const cpuLimit = $('cpu-limit');
    const threadCount = $('thread-count');
    const fullThreadCount = $('full-thread-count');
    const fullPower = $('full-power-mode');
    const gpuBudget = $('gpu-budget');
    const cpuSettings = $('cpu-settings');
    const { xmrWallet: wallet, xmrRelay: proxy, xmrPool: pool, xmrPoolPort } = cpuSettings.dataset;
    const port = Number(xmrPoolPort);
    const xmrConfigured = /^(?:4|8)[1-9A-HJ-NP-Za-km-z]{94}$/.test(wallet || '') &&
        /^wss:\/\/[^\s]+$/.test(proxy || '') && /^[a-z0-9.-]+$/i.test(pool || '') &&
        Number.isInteger(port) && port > 0 && port <= 65535;
    const logicalThreads = navigator.hardwareConcurrency || 2;
    const hardwareThreads = Math.min(32, logicalThreads);
    const minimumBudget = Math.min(80, Math.max(10, Math.ceil(100 / logicalThreads)));
    const cpuAvailable = xmrConfigured && window.isSecureContext && window.WebAssembly && typeof Worker === 'function' && logicalThreads > 1;
    const fullDatasetAvailable = window.crossOriginIsolated && typeof SharedArrayBuffer === 'function' &&
        (!navigator.deviceMemory || navigator.deviceMemory >= 8);
    const gpuAvailable = window.isSecureContext && Boolean(navigator.gpu);
    let xmr = null;
    let cancelXmrLoad = null;
    let session = 0;
    let active = false;
    let worker = null;
    let socket = null;
    let deadline = null;
    let statsTimer = null;
    let job = null;
    let workId = 0;
    let total = 0;
    let accepted = 0;
    let rejected = 0;
    let startedAt = 0;
    let sampleTime = 0;
    let sampleHashes = 0;

    cpuLimit.min = String(minimumBudget);
    cpuLimit.value = String(Math.max(minimumBudget, Number(cpuLimit.value)));
    $('xmr-support').textContent = !xmrConfigured ? 'XMR採掘は準備中です。' :
        !cpuAvailable ? 'このブラウザではXMR採掘を利用できません。' :
            fullDatasetAvailable ? '軽量モードを利用できます。Full powerで高速モードに切り替わります。' :
                'この環境では軽量モードのみ利用できます。';
    if (/^(?:4|8)[1-9A-HJ-NP-Za-km-z]{94}$/.test(wallet || '')) {
        $('xmr-payout').textContent = wallet;
        $('xmr-payout').hidden = false;
    }
    $('gpu-option').disabled = !gpuAvailable;
    if (!gpuAvailable) $('gpu-support').textContent = 'GPU採掘にはHTTPSとWebGPU対応のブラウザ・GPUが必要です。';

    function isCurrent(id) {
        return active && session === id && consent.checked && !document.hidden;
    }

    function setState(state, message) {
        $('miner-status').dataset.state = state;
        $('miner-status').textContent = message;
        $('miner-state-dot').className = `status-dot donate-dot is-${state}`;
        startBtn.disabled = active || !consent.checked || document.hidden || (mode.value === 'gpu' ? !gpuAvailable : !cpuAvailable);
        stopBtn.disabled = !active;
        mode.disabled = active;
        fullPower.disabled = active;
        cpuLimit.disabled = active || fullPower.checked;
        threadCount.disabled = fullThreadCount.disabled = active;
    }

    function threadCap() {
        return fullPower.checked ? hardwareThreads : Math.min(4, Math.floor(hardwareThreads * 0.8) || 1);
    }

    function threads() {
        const max = threadCap();
        const control = fullPower.checked ? fullThreadCount : threadCount;
        const preferred = Number.parseInt(control.value, 10);
        const count = Number.isNaN(preferred) ? (fullPower.checked ? max : 1) : Math.max(1, Math.min(max, preferred));
        control.max = String(max);
        if (control.value) control.value = String(count);
        $('thread-hint').textContent = `${count} thread${count === 1 ? '' : 's'} / max ${max}`;
        return count;
    }

    function workload() {
        return fullPower.checked ? 100 : Math.min(80, Math.max(minimumBudget, Number(cpuLimit.value)));
    }

    function syncSettings() {
        cpuLimit.disabled = active || fullPower.checked;
        threadCount.hidden = fullPower.checked;
        fullThreadCount.hidden = !fullPower.checked;
        $('thread-cap-label').htmlFor = fullPower.checked ? 'full-thread-count' : 'thread-count';
        $('cpu-limit-value').textContent = `${workload()}%`;
        $('gpu-budget-value').textContent = `${gpuBudget.value}%`;
        threads();
        if (worker) worker.postMessage({ kind: 'budget', budget: Number(gpuBudget.value) });
    }

    function stop(message = 'Stopped', state = 'idle') {
        active = false;
        session++;
        cancelXmrLoad?.();
        if (xmr) xmr.destroy();
        xmr = null;
        window.clearTimeout(deadline);
        window.clearInterval(statsTimer);
        if (worker) worker.terminate();
        worker = null;
        if (socket) {
            socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
            socket.close();
        }
        socket = null;
        job = null;
        $('hash-rate').textContent = '0 H/s';
        $('active-threads').textContent = '0';
        setState(state, message);
    }

    function fail(message) {
        stop(message, 'error');
    }

    function armDeadline(milliseconds, message) {
        window.clearTimeout(deadline);
        const id = session;
        deadline = window.setTimeout(() => { if (isCurrent(id)) fail(message); }, milliseconds);
    }

    function resetStats() {
        total = accepted = rejected = sampleHashes = 0;
        sampleTime = performance.now();
        $('hash-rate').textContent = '0 H/s';
        $('total-hashes').textContent = '0';
        $('accepted-shares').textContent = '0';
        $('rejected-shares').textContent = '0';
        $('active-threads').textContent = '0';
    }

    function loadRandomX() {
        if (window.RandomXEmbed) return Promise.resolve(window.RandomXEmbed);
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            function finish(error) {
                window.clearTimeout(timer);
                script.onload = script.onerror = null;
                script.remove();
                cancelXmrLoad = null;
                if (error) reject(error);
                else resolve(window.RandomXEmbed);
            }
            const timer = window.setTimeout(() => finish(new Error('RandomXの読み込みがタイムアウトしました。')), 20000);
            cancelXmrLoad = () => finish(new Error('Stopped'));
            script.src = RANDOMX_BUNDLE;
            script.onload = () => finish(window.RandomXEmbed ? null : new Error('RandomXエンジンが見つかりません。'));
            script.onerror = () => finish(new Error('RandomXエンジンを読み込めませんでした。'));
            document.body.appendChild(script);
        });
    }

    async function startCpu(id, event) {
        const maxThreads = threads();
        const budget = workload();
        const dataset = fullPower.checked && fullDatasetAvailable ? 'full' : 'light';
        setState('loading', 'RandomXを読み込み中…');
        const engine = await loadRandomX();
        if (!isCurrent(id)) return;
        if (engine.version !== '0.3.0') throw new Error('対応するRandomXエンジンのバージョンは0.3.0です。');
        const instance = engine.create({
            wallet, proxy, pool, port, routeQuery: false, headless: true, mode: dataset, replicas: 0,
            maxThreads, initThreads: maxThreads, workload: budget, allowFullWorkload: fullPower.checked,
            memory: fullPower.checked ? 40 : 25, memoryCap: fullPower.checked ? 2.5 : 0.6,
            workerName: 'b4mboo-web'
        });
        xmr = instance;
        if (instance.state.error) throw new Error(instance.state.error.message);
        $('miner-engine').textContent = `CPU · RandomX / ${dataset}`;
        instance.on('state', state => {
            if (!isCurrent(id)) return;
            if (state.phase === 'error') return fail(state.error?.message || 'XMR採掘でエラーが発生しました。');
            if (state.phase === 'stopped') {
                // The engine emits stopped just before publishing a terminal error.
                Promise.resolve().then(() => {
                    if (isCurrent(id) && instance.state.phase === 'stopped') stop(state.status);
                });
                return;
            }
            $('hash-rate').textContent = `${Number(state.hashrate || 0).toFixed(2)} H/s`;
            $('active-threads').textContent = String(state.running ? state.threads : 0);
            $('accepted-shares').textContent = String(state.accepted || 0);
            $('rejected-shares').textContent = String(state.rejected || 0);
            if (state.phase === 'mining') {
                window.clearTimeout(deadline);
                setState('running', 'CPU mining · Monero');
            } else if (state.phase !== 'consent') setState('loading', state.status);
        });
        let acceptedConsent = false;
        instance.on('consent-request', request => {
            if (isCurrent(id)) acceptedConsent = request.accept();
        });
        armDeadline(120000, 'XMR採掘の初期化がタイムアウトしました。');
        if (!instance.start(event) || !acceptedConsent) throw new Error('XMR採掘を開始できませんでした。');
    }

    function send(message) {
        if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('プールへの接続がありません。');
        socket.send(typeof message === 'string' ? message : JSON.stringify(message));
    }

    function dispatchJob() {
        if (!job || !worker) return;
        worker.postMessage({ kind: 'job', id: ++workId, header: job.mining_hash, difficulty: job.difficulty });
    }

    function connectPool(id) {
        setState('loading', 'Quantus Poolに接続中…');
        armDeadline(20000, 'Quantus Poolへの接続がタイムアウトしました。');
        socket = new WebSocket(POOL);
        socket.onopen = () => {
            if (!isCurrent(id)) return;
            const name = `b4mboo-${crypto.randomUUID().slice(0, 8)}`;
            send({ Hello: { payout_address: PAYOUT, worker_name: name, client: 'b4mboo-webgpu/1' } });
        };
        socket.onerror = () => { if (isCurrent(id)) fail('Quantus Poolに接続できませんでした。'); };
        socket.onclose = () => { if (isCurrent(id)) fail('Quantus Poolとの接続が切れたため停止しました。'); };
        socket.onmessage = event => {
            if (!isCurrent(id)) return;
            try {
                const message = JSON.parse(event.data);
                if (message.HelloAck) send('Ready');
                if (message.NewJob) {
                    job = message.NewJob;
                    startedAt = performance.now();
                    dispatchJob();
                    armDeadline(90000, '新しい採掘ジョブを受信できないため停止しました。');
                    setState('running', 'GPU mining · Quantus Pool');
                }
                if (message.ShareAccepted) {
                    $('accepted-shares').textContent = String(++accepted);
                }
                if (message.ShareRejected) {
                    $('rejected-shares').textContent = String(++rejected);
                    if (rejected >= 5 && rejected > accepted) fail('採掘結果の拒否が続いているため停止しました。');
                }
                if (message.Error) fail('Quantus Poolからエラーが返されました。');
            } catch (error) {
                fail(error.message || 'Quantus Poolからの応答を処理できませんでした。');
            }
        };
    }

    function startGpu(id) {
        if (!gpuAvailable) throw new Error('このブラウザではWebGPUを利用できません。');
        setState('loading', 'GPUを初期化中…');
        $('miner-engine').textContent = 'GPU · WebGPU';
        armDeadline(180000, 'GPUの初期化がタイムアウトしました。');
        worker = new Worker('./quantus-gpu-worker.js', { type: 'module' });
        worker.onerror = () => { if (isCurrent(id)) fail('GPUワーカーでエラーが発生しました。'); };
        worker.onmessage = event => {
            if (!isCurrent(id)) return;
            const message = event.data;
            try {
                if (message.kind === 'status') setState('loading', message.message);
                if (message.kind === 'error') return fail(message.message);
                if (message.kind === 'ready') {
                    $('active-threads').textContent = '1 GPU worker';
                    $('gpu-adapter').textContent = `使用GPU: ${message.adapter || 'WebGPU adapter'}`;
                    connectPool(id);
                }
                if (message.jobId !== workId || !job) return;
                if (message.kind === 'timing') {
                    const gpu = message.gpuMs == null ? '取得不可' : `${message.gpuMs.toFixed(2)} ms`;
                    $('gpu-timing').textContent = `1回の処理量: ${message.count.toLocaleString('ja-JP')} / GPU計算: ${gpu} / 全体: ${message.elapsedMs.toFixed(2)} ms`;
                }
                if (message.kind === 'progress' || message.kind === 'found') {
                    total += message.hashes;
                    $('total-hashes').textContent = total.toLocaleString('ja-JP');
                }
                if (message.kind === 'found') {
                    send({ JobResult: {
                        status: 'completed', job_id: job.job_id, nonce: message.nonce, work: message.nonce,
                        hash_count: message.hashes, elapsed_time: (performance.now() - startedAt) / 1000
                    } });
                }
            } catch (error) {
                fail(error.message);
            }
        };
        worker.postMessage({ kind: 'init', budget: Number(gpuBudget.value) });
        statsTimer = window.setInterval(() => {
            const now = performance.now();
            const rate = (total - sampleHashes) / Math.max(0.001, (now - sampleTime) / 1000);
            $('hash-rate').textContent = `${rate.toFixed(2)} H/s`;
            sampleTime = now;
            sampleHashes = total;
        }, 1000);
    }

    startBtn.addEventListener('click', async event => {
        const gpu = mode.value === 'gpu';
        if (active || !consent.checked || document.hidden || (gpu ? !gpuAvailable : !cpuAvailable || !event?.isTrusted)) return;
        active = true;
        const id = ++session;
        resetStats();
        try {
            if (gpu) startGpu(id);
            else await startCpu(id, event);
        } catch (error) {
            if (isCurrent(id)) fail(error.message);
        }
    });
    stopBtn.addEventListener('click', () => stop('Stopped by user'));
    consent.addEventListener('change', () => {
        if (!consent.checked) stop('同意が解除されたため停止しました。');
        else setState('idle', 'Stopped');
    });
    mode.addEventListener('change', () => {
        stop();
        const gpu = mode.value === 'gpu';
        cpuSettings.hidden = gpu;
        $('gpu-settings').hidden = !gpu;
        $('gpu-stats-note').hidden = !gpu;
        $('hash-total-stat').hidden = !gpu;
        $('miner-engine').textContent = 'Waiting';
        resetStats();
        // Changing the resource used requires a fresh opt-in.
        consent.checked = false;
        setState('idle', 'Stopped');
    });
    for (const control of [fullPower, cpuLimit, threadCount, fullThreadCount, gpuBudget]) control.addEventListener('input', syncSettings);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) stop('タブが非表示になったため停止しました。');
        else setState($('miner-status').dataset.state, $('miner-status').textContent);
    });
    window.addEventListener('pagehide', () => stop());
    syncSettings();
    setState('idle', 'Stopped');
}

async function prepareDonate() {
    const serviceWorker = navigator.serviceWorker;
    if (window.crossOriginIsolated || !serviceWorker ||
        !window.location.pathname.endsWith('/donate.html')) {
        initDonate();
        return;
    }

    const reloadKey = 'donate-isolation-reloaded';
    let timeout;
    try {
        if (!sessionStorage.getItem(reloadKey)) {
            const scope = new URL('./donate.html', window.location.href);
            const activate = serviceWorker.register('./donate-isolation.js', { scope: scope.href })
                .then(() => serviceWorker.ready);
            const fallback = new Promise(resolve => {
                timeout = window.setTimeout(resolve, 3000);
            });
            const registration = await Promise.race([activate, fallback]);
            if (registration?.scope === scope.href) {
                sessionStorage.setItem(reloadKey, '1');
                window.location.reload();
                return;
            }
        }
    } catch {
        // Browsers that block service workers or storage can still mine in light mode.
    } finally {
        window.clearTimeout(timeout);
    }
    initDonate();
}

void prepareDonate();
