import type { TestStatus, TestStatusTransition } from "@allurereport/core-api";
import { getCurrentUrl, goTo } from "@allurereport/web-commons";

import {
  NO_SEVERITY,
  PARAMS,
  RESOLUTIONS,
  SEVERITIES,
  STATUSES,
  TRANSITIONS,
  type ResolutionFilterValue,
} from "./constants";
import type {
  AwesomeArrayFieldFilter,
  AwesomeBooleanFieldFilter,
  AwesomeFilter,
  AwesomeFilterGroupSimple,
  Filters,
} from "./model";

export const getTagsFilterUrl = (tags: string[]): string => {
  const url = new URL(getCurrentUrl());

  url.search = "";
  url.hash = "";

  tags.forEach((tag) => {
    url.searchParams.append("tags", tag);
  });

  return url.toString();
};

export const validateTransition = (transition: string): transition is TestStatusTransition => {
  return TRANSITIONS.includes(transition as TestStatusTransition);
};

export const validateStatus = (status: string): status is TestStatus => {
  return STATUSES.includes(status as TestStatus);
};

export const validateSeverity = (severity: string): boolean => {
  return SEVERITIES.includes(severity);
};

export const validateResolution = (resolution: string): resolution is ResolutionFilterValue => {
  return RESOLUTIONS.includes(resolution as ResolutionFilterValue);
};

export const migrateFilterParam = () => {
  if (typeof window === "undefined") {
    return;
  }

  const currentUrl = new URL(getCurrentUrl());

  const hasFilterParam = currentUrl.searchParams.has("filter");

  if (!hasFilterParam) {
    return;
  }

  const filtersParam = currentUrl.searchParams.getAll("filter") ?? [];

  const retryParamFromFilter = filtersParam.includes("retry");
  const flakyParamFromFilter = filtersParam.includes("flaky");
  const retryParamFromUrl = currentUrl.searchParams.get("retry") === "true";
  const flakyParamFromUrl = currentUrl.searchParams.get("flaky") === "true";
  const transitionParamFromUrl = currentUrl.searchParams.get("transition") ?? undefined;
  const transitionParam = filtersParam.find((filter) => validateTransition(filter));

  if (retryParamFromFilter || retryParamFromUrl) {
    currentUrl.searchParams.set("retry", "true");
  } else {
    currentUrl.searchParams.delete("retry");
  }

  if (flakyParamFromFilter || flakyParamFromUrl) {
    currentUrl.searchParams.set("flaky", "true");
  } else {
    currentUrl.searchParams.delete("flaky");
  }

  if (transitionParamFromUrl || transitionParam) {
    currentUrl.searchParams.set("transition", transitionParam ?? "");
  } else {
    currentUrl.searchParams.delete("transition");
  }

  currentUrl.searchParams.delete("filter");

  goTo(currentUrl, { replace: true });
};

export const hasActiveFilters = (filters: Filters): boolean => {
  return !!(
    filters.query?.trim() ||
    filters.status ||
    filters.flaky ||
    filters.retry ||
    filters.retriesStatusChange ||
    (filters.resolution && filters.resolution.length > 0) ||
    (filters.transition && filters.transition.length > 0) ||
    (filters.tags && filters.tags.length > 0) ||
    (filters.categories && filters.categories.length > 0) ||
    (filters.severity && filters.severity.length > 0)
  );
};

export const constructFilterParams = (filters: Filters) => {
  const params = new URLSearchParams();

  if (filters.query) {
    params.set(PARAMS.QUERY, filters.query);
  }

  if (filters.status) {
    params.set(PARAMS.STATUS, filters.status);
  }

  if (filters.flaky) {
    params.set(PARAMS.FLAKY, "true");
  }

  if (filters.retry) {
    params.set(PARAMS.RETRY, "true");
  }

  if (filters.retriesStatusChange) {
    params.set(PARAMS.RETRIES_STATUS_CHANGE, "true");
  }

  if (filters.resolution) {
    filters.resolution.forEach((resolution) => {
      params.append(PARAMS.RESOLUTION, resolution);
    });
  }

  if (filters.transition) {
    filters.transition.forEach((transition) => {
      params.set(PARAMS.TRANSITION, transition);
    });
  }

  if (filters.tags) {
    filters.tags.forEach((tag) => {
      params.set(PARAMS.TAGS, tag);
    });
  }

  if (filters.categories) {
    filters.categories.forEach((category) => {
      params.set(PARAMS.CATEGORIES, category);
    });
  }

  if (filters.severity) {
    filters.severity.forEach((severity) => {
      params.append(PARAMS.SEVERITY, severity);
    });
  }

  if (filters.status) {
    params.set(PARAMS.STATUS, filters.status);
  }

  return params;
};

export const isRetryFilter = (filter: AwesomeFilter): filter is AwesomeBooleanFieldFilter => {
  return filter.type === "field" && filter.value.type === "boolean" && filter.value.key === "retry";
};

export const isRetriesStatusChangeFilter = (filter: AwesomeFilter): filter is AwesomeBooleanFieldFilter => {
  return filter.type === "field" && filter.value.type === "boolean" && filter.value.key === "retriesStatusChange";
};

export const isFlakyFilter = (filter: AwesomeFilter): filter is AwesomeBooleanFieldFilter => {
  return filter.type === "field" && filter.value.type === "boolean" && filter.value.key === "flaky";
};

export const isResolutionFilter = (filter: AwesomeFilter): filter is AwesomeFilterGroupSimple => {
  return filter.type === "group" && filter.fieldKey === "resolutionStatus";
};

export const isTagFilter = (filter: AwesomeFilter): filter is AwesomeArrayFieldFilter => {
  return filter.type === "field" && filter.value.type === "array" && filter.value.key === "tags";
};

export const isCategoryFilter = (filter: AwesomeFilter): filter is AwesomeArrayFieldFilter => {
  return filter.type === "field" && filter.value.type === "array" && filter.value.key === "categories";
};

export const isTransitionFilter = (filter: AwesomeFilter): filter is AwesomeFilterGroupSimple => {
  return filter.type === "group" && filter.fieldKey === "transition";
};

export const isSeverityFilter = (filter: AwesomeFilter): filter is AwesomeFilterGroupSimple => {
  return filter.type === "group" && filter.fieldKey === "severity";
};

/**
 * Converts the severity filter group into the form used to match tree leaves.
 *
 * Test results without a severity label have no `severity` property, so the "no severity" option
 * has to match the missing property instead of comparing it to a value.
 */
export const toSeverityPredicateFilter = (group: AwesomeFilterGroupSimple): AwesomeFilterGroupSimple => ({
  ...group,
  value: group.value.map((filter) => {
    if (filter.value.type !== "string" || filter.value.value !== NO_SEVERITY) {
      return filter;
    }

    return {
      ...filter,
      value: {
        key: filter.value.key,
        value: null,
        type: "null",
      },
    };
  }),
});
