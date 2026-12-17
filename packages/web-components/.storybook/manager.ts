import { addons } from "storybook/manager-api";
import { create } from "storybook/theming";

addons.setConfig({
  layout: { navSize: 200 },
  theme: create({
    base: "light",
    brandTitle: "Allure UI",
  }),
});
