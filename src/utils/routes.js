const APP_BASE_PATH = document.documentElement.dataset.appBasePath || "/";

// Replace with the hosted Render HTTPS origin when deploying the API.
export const API_BASE_URL = "http://localhost:3000";

export function appAsset(path) {
  return `${APP_BASE_PATH}${path.replace(/^\/+/, "")}`;
}

export function routeUrl(route, hash = "") {
  if (APP_BASE_PATH === "/") {
    const path = route === "/flash" ? "/flash" : route === "/orders" ? "/orders" : "/";
    return `${path}${hash}`;
  }
  const path = route === "/flash" ? "flash" : route === "/orders" ? "orders" : "";
  return `${APP_BASE_PATH}${path}${hash}`;
}

export function routeFromUrl(url) {
  if (url.origin !== window.location.origin) return null;
  const requestedView = new URLSearchParams(url.search).get("view");
  if (APP_BASE_PATH === "/") {
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    if (pathname === "/flash" || requestedView === "flash") return "/flash";
    if (pathname === "/orders" || requestedView === "orders") return "/orders";
    return pathname === "/" || pathname === "/index.html" ? "/" : null;
  }

  const baseWithoutSlash = APP_BASE_PATH.replace(/\/+$/, "");
  const isBasePath = url.pathname === baseWithoutSlash || url.pathname === APP_BASE_PATH;
  if (isBasePath) return requestedView === "flash" ? "/flash" : requestedView === "orders" ? "/orders" : "/";
  const relativePath = url.pathname.startsWith(APP_BASE_PATH)
    ? url.pathname.slice(APP_BASE_PATH.length).replace(/\/+$/, "")
    : null;
  if (relativePath === "flash") return "/flash";
  if (relativePath === "orders") return "/orders";
  return relativePath === "" ? requestedView === "flash" ? "/flash" : requestedView === "orders" ? "/orders" : "/" : null;
}

export function apiUrl(path) {
  return new URL(path, `${API_BASE_URL.replace(/\/+$/, "")}/`).href;
}

export function currentRoute() {
  return routeFromUrl(new URL(window.location.href)) || "/";
}


