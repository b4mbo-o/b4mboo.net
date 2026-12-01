// GitHub Pages serves the original document. Add isolation headers to
// navigations within the Donate page's service worker scope.
self.addEventListener('fetch', event => {
    if (event.request.mode !== 'navigate') return;
    const page = new URL(self.registration.scope);
    const request = new URL(event.request.url);
    if (request.origin !== page.origin || request.pathname !== page.pathname) return;

    event.respondWith((async () => {
        const response = await fetch(event.request);
        if (!response.ok || response.redirected || response.status !== 200) return response;
        const headers = new Headers(response.headers);
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        return new Response(response.body, { status: response.status, headers });
    })());
});
