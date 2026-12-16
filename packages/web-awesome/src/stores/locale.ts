import { formatDuration } from "@allurereport/core-api";
import {
  DEFAULT_LOCALE,
  LANG_LOCALE,
  type LangLocale,
  getLocaleDateTimeOverride,
  getReportOptions,
  writeLocalStorage,
  readLocalStorage,
} from "@allurereport/web-commons";
import { computed, signal } from "@preact/signals";
import i18next, { type TOptions } from "i18next";
import type { ReportOptions } from "types";

import { ensureAtSeparator } from "@/utils/atSeparator";

const namespaces = [
  "empty",
  "execution",
  "filters",
  "search",
  "severity",
  "sort-by",
  "sort-by.directions",
  "sort-by.values",
  "statuses",
  "tabs",
  "testSummary",
  "ui",
  "welcome",
  "controls",
  "shortcuts",
  "errors",
  "split",
  "modal",
  "environments",
  "charts",
  "sections",
  "timeline",
  "transitions",
  "trHistory",
  "attachments",
] as const;

export const currentLocale = signal<LangLocale>("en" as LangLocale);
export const currentLocaleIso = computed(() => LANG_LOCALE[currentLocale.value]?.iso ?? LANG_LOCALE.en.iso);

export const getLocale = async () => {
  const { reportLanguage } = getReportOptions<ReportOptions>() ?? {};
  const locale = readLocalStorage("currentLocale") || reportLanguage || DEFAULT_LOCALE;

  await setLocale(locale as LangLocale);
};

export const waitForI18next = i18next
  .use({
    type: "backend",
    read: async (
      language: LangLocale,
      namespace: string,
      callback: (errorValue: unknown, translations: null) => void,
    ) => {
      const loadLocale = language === "en-iso" ? "en" : language;
      await import(`@/locales/${loadLocale}.json`)
        .then((resources: Record<string, null>) => {
          callback(null, resources[namespace]);
        })
        .catch((error) => {
          callback(error, null);
        });
    },
  })
  .init({
    lng: currentLocale.value,
    fallbackLng: "en",
    ns: namespaces,
    interpolation: { escapeValue: false },
  })
  .then(() => {
    i18next.services.formatter!.add("capitalize", (value: string) => {
      return value.charAt(0).toLocaleUpperCase() + value.slice(1);
    });
    i18next.services.formatter!.add(
      "timestamp_date",
      (value: number, lng: string | undefined, options?: Intl.DateTimeFormatOptions) => {
        const override = getLocaleDateTimeOverride(lng ?? currentLocale.value, "date");
        const formatter = new Intl.DateTimeFormat(override?.locale ?? lng, {
          ...options,
          month: "numeric",
          day: "numeric",
          year: "numeric",
          ...(override?.options ?? {}),
        });
        const formatted = formatter.format(value);
        return override?.stripComma ? formatted.replace(",", "") : formatted;
      },
    );

    i18next.services.formatter!.add(
      "timestamp_long",
      (value: number, lng: string | undefined, options?: Intl.DateTimeFormatOptions) => {
        const override = getLocaleDateTimeOverride(lng ?? currentLocale.value, "dateTime");
        const formatter = new Intl.DateTimeFormat(override?.locale ?? lng, {
          ...options,
          month: "numeric",
          day: "numeric",
          year: "numeric",
          hour: "numeric",
          minute: "numeric",
          second: "numeric",
          hour12: false,
          ...(override?.options ?? {}),
        });
        const formatted = formatter.format(value);
        if (override?.includeAtSeparator === false || override?.stripComma) {
          return formatted.replace(",", "");
        }
        return ensureAtSeparator(formatted, i18next.t("ui:at"), formatter.formatToParts(value));
      },
    );
    i18next.services.formatter!.add(
      "timestamp_long_no_seconds",
      (value: number, lng: string | undefined, options?: Intl.DateTimeFormatOptions) => {
        const override = getLocaleDateTimeOverride(lng ?? currentLocale.value, "dateTimeNoSeconds");
        const formatter = new Intl.DateTimeFormat(override?.locale ?? lng, {
          ...options,
          month: "numeric",
          day: "numeric",
          year: "numeric",
          hour: "numeric",
          minute: "numeric",
          hour12: false,
          ...(override?.options ?? {}),
        });
        const formatted = formatter.format(value);
        if (override?.includeAtSeparator === false || override?.stripComma) {
          return formatted.replace(",", "");
        }
        return ensureAtSeparator(formatted, i18next.t("ui:at"), formatter.formatToParts(value));
      },
    );
    i18next.services.formatter!.add("format_duration", (value: number) => {
      return formatDuration(value);
    });
  });

export const useI18n = (namespace: (typeof namespaces)[number]) => {
  const t = computed(
    () =>
      (key: string, options: TOptions = {}) =>
        i18next.t(key, { ns: namespace, ...options }),
  );

  return {
    t: t.value,
    currentLocale: currentLocale.value,
  };
};

export const setLocale = async (locale: LangLocale) => {
  await i18next.changeLanguage(locale as string);
  writeLocalStorage("currentLocale", locale as string);
  currentLocale.value = locale;
  document.documentElement.dir = ["ar", "he", "fa"].includes(locale) ? "rtl" : "ltr";
};
