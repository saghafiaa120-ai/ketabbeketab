/* توکن نشست فقط به درخواست‌های تغییردهندهٔ همین سایت اضافه می‌شود. */
(() => {
    'use strict';
    const originalFetch = window.fetch.bind(window);
    let pendingToken = null;

    function getToken() {
        if (!pendingToken) {
            pendingToken = originalFetch('/api/csrf', { credentials: 'same-origin', cache: 'no-store' })
                .then((response) => {
                    if (!response.ok) throw new Error('دریافت توکن امنیتی انجام نشد.');
                    return response.json();
                })
                .then((data) => data.token)
                .finally(() => { pendingToken = null; });
        }
        return pendingToken;
    }

    window.fetch = async (input, options) => {
        const request = new Request(input, options);
        const url = new URL(request.url, window.location.href);
        if (url.origin !== window.location.origin || /^(GET|HEAD|OPTIONS|TRACE)$/i.test(request.method)) {
            return originalFetch(request);
        }
        const token = await getToken();
        const headers = new Headers(request.headers);
        headers.set('X-CSRF-Token', token);
        return originalFetch(new Request(request, { headers }));
    };
})();
