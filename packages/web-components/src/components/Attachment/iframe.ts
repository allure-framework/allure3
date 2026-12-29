export const getIframeContentHeight = (iframe: HTMLIFrameElement) => {
  const documentElement = iframe.contentDocument?.documentElement;
  const body = iframe.contentDocument?.body;
  const bodyRectHeight = body?.getBoundingClientRect().height ?? 0;
  // `documentElement.scrollHeight` is never less than the iframe height, so it would not let the iframe shrink
  const scrollHeight = body?.scrollHeight ?? 0;
  const offsetHeight = Math.max(body?.offsetHeight ?? 0, documentElement?.offsetHeight ?? 0);

  return Math.ceil(Math.max(bodyRectHeight, scrollHeight, offsetHeight));
};
