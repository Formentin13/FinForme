// Cache de apoio para uso sem internet. Sempre tenta a rede primeiro e REVALIDA os arquivos (cache: "no-cache"),
// para que a versão nova publicada chegue logo ao aplicativo instalado.
const CACHE = "finforme-v1.13.0";
const FILES = ["./", "./index.html", "./app.js", "./engine.js", "./parsers.js", "./icons.js", "./manifest.json",
  "./lib/react.js", "./lib/react-dom.js", "./lib/htm.js", "./lib/pdf.js", "./lib/pdf.worker.js",
  "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png", "./icons/logo-icon.png", "./icons/logo.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(FILES.map((f) => c.add(new Request(f, { cache: "reload" })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("finforme-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const same = new URL(e.request.url).origin === self.location.origin;
  e.respondWith(
    fetch(e.request, same ? { cache: "no-cache" } : undefined)
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {}); return res; })
      .catch(() => caches.match(e.request).then((r) => r || (e.request.mode === "navigate" ? caches.match("./index.html") : undefined)))
  );
});
