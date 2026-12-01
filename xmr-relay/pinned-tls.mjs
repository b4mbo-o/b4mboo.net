import { connect } from 'node:tls';
import { Duplex } from 'node:stream';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export function matchesCertificate(raw, fingerprint) {
    if (!raw || !/^[a-f0-9]{64}$/i.test(fingerprint || '')) return false;
    const actual = createHash('sha256').update(raw).digest();
    return timingSafeEqual(actual, Buffer.from(fingerprint, 'hex'));
}

// HashVault uses a self-signed, non-hostname certificate. Its exact public
// certificate is authenticated by SHA-256 pinning before any Stratum writes.
export function connectPinned({ hostname, port }, fingerprint) {
    if (!/^[a-f0-9]{64}$/i.test(fingerprint || '')) throw new Error('Missing pool certificate pin');
    const socket = connect({ host: hostname, port, servername: isIP(hostname) ? undefined : hostname, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    socket.setTimeout(10000, () => socket.destroy(new Error('TLS handshake timeout')));
    const opened = new Promise((resolve, reject) => {
        socket.once('error', reject);
        socket.once('close', () => reject(new Error('Pool closed before verification')));
        socket.once('secureConnect', () => {
            if (!matchesCertificate(socket.getPeerCertificate().raw, fingerprint)) {
                socket.destroy(new Error('Pool certificate pin mismatch'));
                return;
            }
            socket.setTimeout(120000, () => socket.destroy(new Error('Pool idle timeout')));
            resolve();
        });
    });
    // The bridge consumes opened and never writes until it resolves.
    const streams = Duplex.toWeb(socket);
    const closed = new Promise(resolve => socket.once('close', resolve));
    return { ...streams, opened, closed, close: async () => { socket.destroy(); } };
}
