import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { currentLocale } from "@/stores/locale";
import { formatTimeRange, preciseDateTimeOptions, timestampToDate } from "@/utils/time";

const numericDateTimeOptions: Intl.DateTimeFormatOptions = {
  month: "numeric",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
  hour12: false,
};

vi.mock("@/stores/locale", () => {
  const currentLocale = { value: "en" };
  const currentLocaleIso = {
    get value() {
      return currentLocale.value === "fr" ? "fr-FR" : "en-US";
    },
  };

  return {
    currentLocale,
    currentLocaleIso,
    useI18n: () => ({
      t: (key: string) => {
        if (key !== "at") {
          return key;
        }

        return currentLocale.value === "fr" ? "à" : "at";
      },
    }),
  };
});

vi.mock("@allurereport/web-commons", async (importOriginal) => ({
  ...(await importOriginal()),
  getLocaleDateTimeOverride: () => undefined,
}));

afterEach(() => {
  currentLocale.value = "en";
});

describe("utils > timestampToDate", () => {
  it("should keep Intl-provided at separator for long English dates", () => {
    const timestamp = 1527776360360;
    const options: Intl.DateTimeFormatOptions = {
      month: "long",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    };
    const intlFormatted = new Intl.DateTimeFormat("en-US", options).format(new Date(timestamp));
    const formatted = timestampToDate(timestamp, options);

    expect(formatted).toBe(intlFormatted);
    expect(formatted).not.toContain("May 31 at 2018 at");
  });

  it("should add at separator when Intl returns comma-separated date and time", () => {
    const timestamp = 1779887536194;
    const intlFormatted = new Intl.DateTimeFormat("en-US", numericDateTimeOptions).format(new Date(timestamp));

    expect(timestampToDate(timestamp, numericDateTimeOptions)).toBe(intlFormatted.replace(",", " at"));
  });

  it("should keep the fractional seconds comma for fr-FR", () => {
    currentLocale.value = "fr";
    const timestamp = 1779887536194;
    const intlFormatted = new Intl.DateTimeFormat("fr-FR", preciseDateTimeOptions).format(new Date(timestamp));

    expect(intlFormatted).toContain(",194");
    expect(timestampToDate(timestamp, preciseDateTimeOptions)).toBe(intlFormatted);
  });

  it("should return undefined for timestamps outside the valid Date range", () => {
    expect(timestampToDate(1779887537802000000)).toBeUndefined();
  });
});

describe("utils > formatTimeRange", () => {
  const start = 1779887536194;
  const stop = 1779887537802;
  const format = (timestamp: number) =>
    new Intl.DateTimeFormat("en-US", preciseDateTimeOptions).format(new Date(timestamp)).replace(",", " at");

  it("should label the start and the stop, one per line", () => {
    expect(formatTimeRange(start, stop)).toBe(`start: ${format(start)}\nstop: ${format(stop)}`);
  });

  it("should keep milliseconds so that steps starting within the same second can be told apart", () => {
    const [first, second] = (formatTimeRange(start, start + 1) as string).split("\n");

    expect(first).toContain(".194");
    expect(second).toContain(".195");
  });

  it("should order the lines by time and keep every label with its own timestamp", () => {
    // clock skew between machines can produce a stop that is earlier than the start
    const later = start + 1000;
    const [first, second] = (formatTimeRange(later, start) as string).split("\n");

    expect(first).toBe(`stop: ${format(start)}`);
    expect(second).toBe(`start: ${format(later)}`);
  });

  it("should fall back to the single known timestamp, keeping its label", () => {
    expect(formatTimeRange(undefined, stop)).toBe(`stop: ${format(stop)}`);
    expect(formatTimeRange(start, undefined)).toBe(`start: ${format(start)}`);
  });

  it("should return undefined when neither timestamp is known", () => {
    expect(formatTimeRange()).toBeUndefined();
    expect(formatTimeRange(undefined, undefined)).toBeUndefined();
  });

  it("should keep the fractional seconds comma and labels intact for fr-FR", () => {
    currentLocale.value = "fr";
    const frFormat = (timestamp: number) =>
      new Intl.DateTimeFormat("fr-FR", preciseDateTimeOptions).format(new Date(timestamp));

    expect(frFormat(start)).toContain(",194");
    expect(formatTimeRange(start, stop)).toBe(`start: ${frFormat(start)}\nstop: ${frFormat(stop)}`);
  });

  it("should skip timestamps outside the valid Date range and keep the remaining valid one", () => {
    // nanoseconds instead of milliseconds: new Date(...) is invalid and formatting it throws RangeError
    const invalid = 1779887537802000000;

    expect(formatTimeRange(start, invalid)).toBe(`start: ${format(start)}`);
    expect(formatTimeRange(invalid, stop)).toBe(`stop: ${format(stop)}`);
    expect(formatTimeRange(invalid, invalid)).toBeUndefined();
  });
});
