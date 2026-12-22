declare global {
  interface Window {
    reportDataReady: boolean;
    reportData: Record<string, any>;
    __allureLiveReload?: (reportUuid?: string) => void | Promise<void>;
  }
}

export {};
