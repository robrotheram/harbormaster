self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Only dashboard navigations need a fallback. Keep project data and session
// responses on their normal network paths, including after sign-out.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (
    request.method === "GET" &&
    request.mode === "navigate" &&
    request.destination === "document" &&
    request.url.startsWith(self.registration.scope)
  ) {
    event.respondWith(fetch(request).catch(offlinePage));
  }
});

function offlinePage() {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Offline · Harbormaster</title>
  <style>
    body { margin: 0; min-height: 100svh; display: grid; place-items: center; font: 1rem/1.5 system-ui, sans-serif; }
    main { max-width: 28rem; padding: 1.5rem; }
    h1 { margin: 0; font-size: 1.5rem; }
    a { display: inline-block; padding-block: .75rem; color: LinkText; }
  </style>
</head>
<body>
  <main>
    <h1>Harbormaster is offline</h1>
    <p>Check your connection, then try again to open this page.</p>
    <a href="">Try again</a>
  </main>
</body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      },
    },
  );
}
