import type { ReportResolutionCategories } from "types";

import { createCategoryWidget } from "@/stores/categoryWidget";

export const {
  store: resolutionCategoriesStore,
  reportData: reportResolutionCategories,
  fetchData: fetchResolutionCategoriesData,
} = createCategoryWidget<ReportResolutionCategories>("resolution-categories.json", { groups: [] });
