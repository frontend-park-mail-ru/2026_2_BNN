import { SharePage } from "@/pages/share/page";
import { InvitePage } from "@/pages/invite/page";
import { invitePath } from "@/utils/note-invite";
import { NotesPage } from "@/pages/notes";
import { LoginPage } from "@/pages/auth/login";
import { LoginTwoFactorPage } from "@/pages/auth/login-2fa";
import { SignupPage } from "@/pages/auth/signup";
import { NotFoundPage } from "@/pages/notfound";
import { returnToOnlineconf } from "@/utils/onlineconf-return";
import { ensureAuth } from "@/flux/auth/auth-actions";
import { rememberNotePath, takeNotePath } from "@/utils/auth-return";

/** Данные текущего маршрута, которые страница получает от роутера. */
export interface PageContext {
  /** Путь без query и hash. */
  path: string;
  /** Параметры из шаблона, например `id` в `/notes/:id`. */
  params: Partial<Record<string, string>>;
}

/** Контракт SPA-страницы: отрисовка, подключение и снятие обработчиков. */
interface Page {
  /** Проверяет сохранение перед уходом. При false текущая страница остаётся открыта. */
  beforeLeave?(): Promise<boolean>;
  getUrl?(): string;
  updateRoute?(context: PageContext): boolean;
  /** Возвращает HTML страницы. */
  render(context: PageContext): Promise<string>;
  /** Подключает обработчики после вставки разметки в DOM. */
  mount?(root: ParentNode, context: PageContext): void | Promise<void>;
  /** Снимает обработчики при уходе с маршрута. */
  destroy?(): void | Promise<void>;
}

/** Запись таблицы маршрутов. */
interface RouteRecord {
  /** Шаблон пути, например `/notes/:id`. */
  path: string;
  /** Страница, которую открывает этот маршрут. */
  page: Page;
  /** Маршрут доступен только авторизованному пользователю. */
  auth?: boolean;
  /** Маршрут доступен только гостю. */
  guest?: boolean;
}

const notesPage = new NotesPage();
const notFoundPage = new NotFoundPage();
const loginPage = new LoginPage();
const loginTwoFactorPage = new LoginTwoFactorPage();
const signupPage = new SignupPage();

const invitePage = new InvitePage();
const routes: RouteRecord[] = [
  { path: "/share", page: new SharePage() },
  { path: "/invite", page: invitePage, auth: true },
  { path: "/invite/:token", page: invitePage, auth: true },
  { path: "/", page: notesPage, auth: true },
  { path: "/notes", page: notesPage, auth: true },
  { path: "/notes/favorites/:id", page: notesPage, auth: true },
  { path: "/notes/favorites", page: notesPage, auth: true },
  { path: "/notes/notifications", page: notesPage, auth: true },
  { path: "/notes/all", page: notesPage, auth: true },
  { path: "/notes/:id", page: notesPage, auth: true },
  { path: "/login", page: loginPage, guest: true },
  { path: "/login/2fa", page: loginTwoFactorPage, guest: true },
  { path: "/signup", page: signupPage, guest: true },
  { path: "/profile", page: notesPage, auth: true },
];

/**
 * Сопоставляет URL-путь с шаблоном маршрута и извлекает параметры.
 *
 * @param pattern Шаблон маршрута, например `/notes/:id`.
 * @param path Текущий путь без query и hash.
 * @returns Параметры маршрута или `null`, если путь не совпал.
 */
function matchRoute(pattern: string, path: string): Record<string, string> | null {
  const patternParts = pattern.split("/").filter(Boolean);
  const pathParts = path.split("/").filter(Boolean);

  if (patternParts.length !== pathParts.length) {
    return null;
  }

  const params: Record<string, string> = {};

  for (let i = 0; i < patternParts.length; i++) {
    const patternPart = patternParts[i];
    const pathPart = pathParts[i];

    if (patternPart.startsWith(":")) {
      try {
        params[patternPart.slice(1)] = decodeURIComponent(pathPart);
      } catch {
        return null;
      }
    } else if (patternPart !== pathPart) {
      return null;
    }
  }

  return params;
}

let currentPage: Page | null = null;
let renderId = 0;
let currentUrl = window.location.pathname;

/**
 * Выбирает страницу по URL, проверяет доступ и монтирует её.
 */
export async function router(): Promise<void> {
  const thisRender = ++renderId;
  const path = window.location.pathname;
  let page: Page = notFoundPage;
  let params: Record<string, string> = {};
  let matchedRoute: RouteRecord | null = null;

  for (const route of routes) {
    const match = matchRoute(route.path, path);

    if (match) {
      matchedRoute = route;
      page = route.page;
      params = match;
      break;
    }
  }

  if (matchedRoute?.auth) {
    const ok = await ensureAuth();
    if (thisRender !== renderId) return;

    if (!ok) {
      rememberNotePath(page === invitePage ? (invitePath(new URL(location.href)) ?? "") : path);
      await navigate("/login");
      return;
    }
    if (returnToOnlineconf()) return;

    if (path === "/" || path === "/notes") {
      const target = takeNotePath();
      if (target !== "/notes") {
        await navigate(target);
        return;
      }
    }
  }

  if (matchedRoute?.guest) {
    const ok = await ensureAuth();
    if (thisRender !== renderId) return;

    if (ok) {
      if (returnToOnlineconf()) return;
      await navigate(takeNotePath());
      return;
    }
  }

  const leaving = currentPage;
  if (leaving?.beforeLeave) {
    const saved = await leaving.beforeLeave();
    if (thisRender !== renderId) return;
    if (!saved) {
      history.replaceState(null, "", leaving.getUrl?.() ?? currentUrl);
      return;
    }
  }
  const context: PageContext = { path, params };
  if (leaving === page && page.updateRoute?.(context)) {
    currentUrl = path;
    return;
  }
  currentPage = null;
  await leaving?.destroy?.();
  if (thisRender !== renderId) return;

  const root = document.querySelector("#app");
  if (!root) {
    return;
  }

  const html = await page.render(context);

  if (thisRender !== renderId) {
    return;
  }

  root.innerHTML = html;
  currentPage = page;
  currentUrl = path;

  if (page.mount) {
    void page.mount(root, context);
  }
}

/**
 * Переходит на адрес внутри приложения без перезагрузки страницы.
 *
 * @param url Целевой адрес.
 */
export async function navigate(url: string): Promise<void> {
  const currentPath = window.location.pathname + window.location.search + window.location.hash;

  if (url === currentPath) {
    return;
  }

  history.pushState(null, "", url);
  await router();
}

/**
 * Перехватывает клики по ссылкам с `data-link` и открывает их через роутер.
 */
export function setupLinkHandling(): void {
  document.addEventListener("click", (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    const link = target.closest("a[data-link]");
    if (
      !(link instanceof HTMLAnchorElement) ||
      link.hasAttribute("download") ||
      (link.target && link.target !== "_self") ||
      link.origin !== location.origin
    ) {
      return;
    }

    const href = link.getAttribute("href");
    if (!href) {
      return;
    }

    event.preventDefault();
    void navigate(href);
  });
}

/**
 * Открывает предыдущую или следующую страницу из истории браузера через роутер.
 */
export function setupPopStateHandling(): void {
  window.addEventListener("popstate", () => {
    void router();
  });
}

/**
 * Запускает роутер и подключает обработчики ссылок и истории браузера.
 */
export async function initRouter(): Promise<void> {
  await router();
  setupLinkHandling();
  setupPopStateHandling();
}
