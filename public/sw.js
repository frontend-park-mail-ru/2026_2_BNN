const STATIC_CACHE = "bnn-static-__BUILD_ID__";
const API_CACHE = "bnn-api";
const HANDLEBARS_RUNTIME_URL =
  "https://cdn.jsdelivr.net/npm/handlebars@4.7.10/dist/handlebars.runtime.min.js";
const MANIFEST_URL = "/manifest.webmanifest";
const TEMPLATES_URL = "/templates.compiled.js";

const SHELL_FILES = [
  MANIFEST_URL,
  "/assets/icons/pwa/bnn-apple-touch-icon-180.png?v=2",
  "/assets/icons/pwa/bnn-letter-192.png",
  "/assets/icons/pwa/bnn-letter-512.png",
  "/assets/icons/ui/sprite.svg?v=5",
  "/assets/icons/bnn-favicon.svg",
  "/assets/icons/bnn-wordmark.svg",
  "/assets/icons/bnn-wordmark-dark.svg",
  "/assets/images/avatar-default.svg",
  "/assets/images/avatar-default-dark.svg",
  "/assets/images/background_v1.svg",
  "/assets/images/background-dark.webp",
  ...[
    "lagoon",
    "dunes",
    "arches",
    "pebbles",
    "ribbon",
    "terraces",
    "tide",
    "halo",
    "folds",
    "islands",
    "vault",
    "petals",
  ].map((id) => `/assets/note-covers/${id}.svg`),
  "/assets/fonts/Comfortaa/static/Comfortaa-Light.woff2",
  "/assets/fonts/Comfortaa/static/Comfortaa-Regular.woff2",
  "/assets/fonts/Comfortaa/static/Comfortaa-Medium.woff2",
  "/assets/fonts/Comfortaa/static/Comfortaa-SemiBold.woff2",
  "/assets/fonts/Comfortaa/static/Comfortaa-Bold.woff2",
  "/assets/fonts/Nunito/static/Nunito-Regular.woff2",
  "/assets/fonts/Nunito/static/Nunito-SemiBold.woff2",
];
const API_PATHS = ["/api/auth/me", "/api/notes/", "/api/attachments/", "/avatars/", "/api/tags"];
const BYPASS_PATHS = ["/api/", "/swagger/", "/grafana/", "/mcp/"];
const NOTE_PATH = /^\/api\/notes\/[^/]+$/;

/**
 * Ответ, когда сети нет и в кэше ничего не нашлось.
 * Для API это JSON 503, для перехода — короткая HTML-страница.
 *
 * @param request Перехваченный запрос.
 * @returns Ответ со статусом 503.
 */
function offlineResponse(request) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/")) {
    return new Response(JSON.stringify({ message: "Нет сети" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
  if (request.mode === "navigate") {
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>Offline</title><p>Нет сети. Откройте приложение онлайн хотя бы один раз.</p>',
      {
        status: 503,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }
    );
  }
  return new Response("", { status: 503, statusText: "Offline" });
}

/**
 * Добавляет путь `/assets/*.js` или `.css` в набор прекэша.
 * Скрипт ещё и ставится в очередь, чтобы вытащить из него `import`.
 *
 * @param path Путь файла из HTML или из другого скрипта.
 * @param found Уже собранные пути.
 * @param queue Скрипты, которые ещё надо прочитать.
 */
function rememberAsset(path, found, queue) {
  if (!path.startsWith("/assets/") || found.has(path) || !/\.(?:js|css)$/.test(path)) {
    return;
  }
  found.add(path);
  if (path.endsWith(".js")) {
    queue.push(path);
  }
}

/** Собирает скрипты из HTML и из их import, включая проверки современного браузера. */
async function collectAssets(html) {
  const found = new Set();
  const queue = [];
  for (const match of html.matchAll(/\/assets\/[^"'\\\s>]+\.(?:js|css)/g)) {
    rememberAsset(match[0], found, queue);
  }

  while (queue.length > 0) {
    const path = queue.shift();
    try {
      const response = await fetch(path, { cache: "reload" });
      if (!response.ok) {
        continue;
      }
      const source = await response.text();
      for (const match of source.matchAll(/\/assets\/[^"'\\\s>]+\.js/g)) {
        rememberAsset(match[0], found, queue);
      }
    } catch {
      // Нет сети на установке: файл попадёт в кэш при следующем открытии онлайн.
    }
  }

  return [...found];
}

/**
 * Кладёт файлы в кэш по одному.
 * Ошибка одного пути не отменяет установку остальных.
 *
 * @param cache Открытый статический кэш.
 * @param paths Пути оболочки и собранных ассетов.
 */
async function putPaths(cache, paths) {
  await Promise.all(
    paths.map(async (path) => {
      try {
        await cache.add(new Request(path, { cache: "reload" }));
      } catch {
        // Один битый файл не должен срывать установку всего кэша.
      }
    })
  );
}

/**
 * При установке worker скачивает `/`, шрифты и скрипты, на которые ссылается страница.
 */
async function precache() {
  const cache = await caches.open(STATIC_CACHE);
  const page = await fetch("/", { cache: "reload" });
  if (!page.ok) throw new Error("Не удалось загрузить оболочку приложения");
  const html = await page.clone().text();
  const assets = await collectAssets(html);

  try {
    await cache.add(
      new Request(HANDLEBARS_RUNTIME_URL, {
        mode: "cors",
        credentials: "omit",
        cache: "reload",
      })
    );
  } catch (error) {
    console.warn("Не удалось закэшировать Handlebars Runtime с CDN", error);
  }

  await cache.add(new Request(TEMPLATES_URL, { cache: "reload" }));
  await cache.put("/", page);
  await putPaths(cache, [...SHELL_FILES, ...assets]);
}

/**
 * Удаляет кэши прошлых сборок. Текущий статический кэш и `bnn-api` оставляет.
 */
async function removeOldCaches() {
  const names = await caches.keys();
  const old = names.filter((name) => name.startsWith("bnn-static-") && name !== STATIC_CACHE);
  await Promise.all(old.map((name) => caches.delete(name)));
}

/**
 * Отдаёт ответ из кэша. Если его нет, идёт в сеть и сохраняет ответ 200.
 *
 * @param request Исходный запрос.
 * @param cacheName Имя кэша.
 * @returns Ответ из кэша, сети или заглушка 503.
 */
async function fromCache(request, cacheName) {
  const cache = await caches.open(cacheName).catch(() => null);
  const cached = await cache?.match(request, { ignoreVary: true }).catch(() => null);
  if (cached) {
    return cached;
  }

  try {
    const response = await fetch(request);
    if (response.status === 200) {
      await cache?.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const fresh = await cache?.match(request, { ignoreVary: true }).catch(() => null);
    return fresh ?? offlineResponse(request);
  }
}

/**
 * Загружает свежий ресурс, сохраняя офлайн-копии HTML и шаблонов одной сборки.
 *
 * @param request Исходный запрос.
 * @param cacheKey Путь ресурса в статическом кэше.
 * @returns Ответ сети или офлайн-копия.
 */
async function networkOrPrecached(request, cacheKey) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(STATIC_CACHE).catch(() => null);
    const cached = await cache?.match(cacheKey, { ignoreVary: true }).catch(() => null);
    return cached ?? offlineResponse(request);
  }
}

/**
 * Сначала спрашивает сеть и кэширует ответ 200. При обрыве отдаёт кэш.
 *
 * @param request Исходный запрос.
 * @param cacheName Имя кэша API.
 * @param cacheKey Ключ записи. По умолчанию сам запрос.
 * @returns Свежий ответ, кэш или JSON 503.
 */
async function networkFirst(request, cacheName, cacheKey = request) {
  const cache = await caches.open(cacheName).catch(() => null);

  try {
    const response = await fetch(request);
    if (response.status === 200) {
      await cache?.put(cacheKey, response.clone()).catch(() => {});
    } else if ([401, 403, 404, 410].includes(response.status)) {
      await cache?.delete(cacheKey, { ignoreVary: true }).catch(() => {});
    }
    return response;
  } catch {
    const cached = await cache?.match(cacheKey, { ignoreVary: true }).catch(() => null);
    if (cached) {
      return cached;
    }
    return offlineResponse(request);
  }
}

/**
 * После успешного PUT кладёт заметку в кэш API, после DELETE убирает её оттуда.
 *
 * @param request PUT или DELETE `/api/notes/:id`.
 * @returns Ответ сервера.
 */
async function syncNote(request) {
  const response = await fetch(request);

  try {
    if (!response.ok) return response;
    const cache = await caches.open(API_CACHE);
    if (request.method === "PUT") {
      await cache.put(request.url, response.clone());
    } else {
      await cache.delete(request.url);
    }
  } catch {
    // Сервер уже сохранил изменение, даже если локальный кэш недоступен.
  }

  return response;
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(removeOldCaches().then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method === "GET" && url.href === HANDLEBARS_RUNTIME_URL) {
    event.respondWith(fromCache(request, STATIC_CACHE));
    return;
  }

  if (
    url.origin === self.location.origin &&
    (url.pathname === "/share" ||
      url.pathname.startsWith("/api/public/") ||
      url.pathname === "/api/shared-note/copy" ||
      url.pathname.endsWith("/share-link"))
  )
    return;

  if (
    url.origin !== self.location.origin ||
    url.pathname === "/onlineconf" ||
    url.pathname.startsWith("/onlineconf/") ||
    url.pathname.startsWith("/api/onlineconf/")
  ) {
    return;
  }

  if (NOTE_PATH.test(url.pathname) && (request.method === "PUT" || request.method === "DELETE")) {
    event.respondWith(syncNote(request));
    return;
  }

  if (request.method !== "GET") {
    return;
  }

  if (API_PATHS.some((path) => url.pathname.startsWith(path))) {
    if (request.cache === "no-store") {
      event.respondWith(fetch(request));
      return;
    }
    event.respondWith(networkFirst(request, API_CACHE));
    return;
  }

  if (
    BYPASS_PATHS.some((path) => url.pathname === path.slice(0, -1) || url.pathname.startsWith(path))
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(networkOrPrecached(request, "/"));
    return;
  }

  if (url.pathname === MANIFEST_URL) {
    event.respondWith(
      networkOrPrecached(new Request(request, { cache: "no-cache" }), MANIFEST_URL)
    );
    return;
  }

  if (url.pathname === TEMPLATES_URL) {
    event.respondWith(networkOrPrecached(request, TEMPLATES_URL));
    return;
  }

  event.respondWith(fromCache(request, STATIC_CACHE));
});

async function activePushUser() {
  const cache = await caches.open("bnn-push");
  return (await cache.match("/__calendar_user"))?.text();
}
self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let data;
      try {
        data = event.data?.json();
      } catch {
        return;
      }
      if (
        data?.type !== "note_reminder" ||
        !data.user_id ||
        data.user_id !== (await activePushUser()) ||
        !data.notification_id ||
        !data.note_id
      )
        return;
      await self.registration.showNotification("Напоминание о заметке", {
        tag: data.notification_id,
        icon: "/assets/icons/pwa/bnn-letter-192.png",
        data,
      });
      for (const client of await self.clients.matchAll({ type: "window" }))
        client.postMessage({ ...data, open: false });
    })()
  );
});
self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data;
  if (data?.type !== "note_reminder") return;
  event.notification.close();
  event.waitUntil(
    (async () => {
      if (
        !data.user_id ||
        data.user_id !== (await activePushUser()) ||
        !/^[a-f0-9-]{36}$/i.test(data.note_id)
      )
        return;
      const windows = await self.clients.matchAll({ type: "window" });
      const client = windows.find((w) => new URL(w.url).pathname.startsWith("/notes"));
      if (client) {
        await client.focus();
        client.postMessage({ ...data, open: true });
      } else await self.clients.openWindow("/notes/" + data.note_id);
    })()
  );
});
