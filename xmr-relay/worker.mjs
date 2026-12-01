import { connect } from 'cloudflare:sockets';
import { authorize, bridge, relayConfig } from './bridge.mjs';

export default {
    fetch(request, env) {
        const status = authorize(request, env.SITE_ORIGIN);
        if (status !== 101) return new Response(null, { status });
        const config = relayConfig(env);
        if (!config) return new Response(null, { status: 503 });

        const [client, server] = Object.values(new WebSocketPair());
        server.accept();
        bridge(server, connect, config);
        return new Response(null, { status: 101, webSocket: client });
    }
};
