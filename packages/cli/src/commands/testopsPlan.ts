import { Command } from "clipanion";

import { TestOpsPlanCommand } from "./testops/plan.js";

export class LegacyTestOpsPlanCommand extends TestOpsPlanCommand {
  static override paths = [["testops-plan"]];

  static override usage = Command.Usage({
    description: "Deprecated: use 'allure testops plan' instead",
  });

  override async execute() {
    this.context.stderr.write("Warning: 'allure testops-plan' is deprecated. Use 'allure testops plan' instead.\n");
    return super.execute();
  }
}
