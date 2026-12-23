import type { CiType } from "@allurereport/core-api";

export const pipelinePart = (value?: string): string | undefined => value?.trim() || undefined;

export const parseBuildUrl = (value: string): URL | undefined => {
  const url = URL.parse(value);

  return url?.protocol === "https:" || url?.protocol === "http:" ? url : undefined;
};

export const pipelineInstance = (url: string): string | undefined => {
  const instance = parseBuildUrl(url);

  // Credentials, query parameters and fragments must not become persistent job identifiers.
  return instance ? `${instance.origin}${instance.pathname.replace(/\/+$/, "")}` : undefined;
};

export const pipelineScope = (type: CiType, ...parts: (string | undefined)[]): string | undefined => {
  const encoded: string[] = [type];

  for (const value of parts) {
    const part = pipelinePart(value);

    if (!part) {
      return undefined;
    }

    encoded.push(encodeURIComponent(part));
  }

  return encoded.join(":");
};
