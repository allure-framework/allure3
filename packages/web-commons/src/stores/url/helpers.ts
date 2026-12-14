export const subscribeToUrlChange = (callback: () => void) => {
  if (typeof window === "undefined") {
    return;
  }

  window.addEventListener("popstate", callback);
  window.addEventListener("replaceState", callback);
  window.addEventListener("pushState", callback);
  window.addEventListener("hashchange", callback);

  return () => {
    window.removeEventListener("popstate", callback);
    window.removeEventListener("replaceState", callback);
    window.removeEventListener("pushState", callback);
    window.removeEventListener("hashchange", callback);
  };
};

type NavigateTo =
  | URL
  | string
  | {
      path: string;
    };

type NavigateToOptions = {
  replace?: boolean;
};

const getUrl = (to: NavigateTo) => {
  if (typeof to === "string") {
    return to;
  }

  if (to instanceof URL) {
    return to;
  }

  return new URL(to.path, getCurrentUrl());
};

export const isSameDocumentUrl = (url: URL, currentHref: string = getCurrentUrl()) => {
  try {
    const currentUrl = new URL(currentHref);

    return url.protocol === currentUrl.protocol && url.host === currentUrl.host && url.pathname === currentUrl.pathname;
  } catch {
    return false;
  }
};

export const toSameDocumentHistoryUrl = (url: URL) => {
  const fileName = url.pathname.split("/").pop() || ".";

  return `${fileName}${url.search}${url.hash}`;
};

/**
 * Browsers drop the credentials (`user:pass@`) from `location.href` and from `<base href>`,
 * but keep them in `document.URL`. `history.replaceState` / `pushState` reject a URL whose credentials
 * differ from the document URL, so a report opened via `https://user:pass@host/...` must get
 * the history URL built from `document.URL`.
 */
export const toCredentialedHistoryUrl = (url: URL, documentHref: string) => {
  try {
    const documentUrl = new URL(documentHref);

    if (!documentUrl.username && !documentUrl.password) {
      return undefined;
    }

    documentUrl.search = url.search;
    documentUrl.hash = url.hash;

    return documentUrl.href;
  } catch {
    return undefined;
  }
};

const toHistoryUrl = (url: URL, documentHref: string) =>
  toCredentialedHistoryUrl(url, documentHref) ?? toSameDocumentHistoryUrl(url);

export const getHistoryUrl = (
  to: NavigateTo,
  currentHref: string = getCurrentUrl(),
  documentHref: string = getDocumentUrl(),
) => {
  const url = getUrl(to);

  if (url instanceof URL) {
    return isSameDocumentUrl(url, currentHref) ? toHistoryUrl(url, documentHref) : url;
  }

  try {
    const absoluteUrl = new URL(url, currentHref);

    return isSameDocumentUrl(absoluteUrl, currentHref) ? toHistoryUrl(absoluteUrl, documentHref) : url;
  } catch {
    return url;
  }
};

export const goTo = (to: NavigateTo, options?: NavigateToOptions) => {
  if (typeof window === "undefined") {
    return;
  }

  const url = getHistoryUrl(to);

  if (options?.replace) {
    window.history.replaceState(null, "", url);
    // Because nothing is triggered when replaceState is called, we need to dispatch an event to notify the subscribers
    window.dispatchEvent(new Event("replaceState"));
  } else {
    window.history.pushState(null, "", url);
    window.dispatchEvent(new Event("pushState"));
  }
};

export const getCurrentUrl = () => {
  if (typeof window === "undefined") {
    return "";
  }

  return window.location.href;
};

const getDocumentUrl = () => {
  if (typeof document === "undefined") {
    return "";
  }

  return document.URL;
};

export const paramsToSearchParams = (
  params: Record<string, string | string[]>,
  searchParams: URLSearchParams = new URLSearchParams(),
) => {
  Object.entries(params).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      for (const v of value) {
        searchParams.append(key, v);
      }
    } else {
      searchParams.set(key, value);
    }
  });

  return searchParams;
};

export const searchParamsToParams = (searchParams: URLSearchParams) => {
  const params: Record<string, string | string[]> = {};

  searchParams.forEach((value, key) => {
    if (key in params) {
      if (Array.isArray(params[key])) {
        params[key].push(value);
      } else {
        params[key] = [params[key], value];
      }
    } else {
      params[key] = value;
    }
  });

  return params;
};
