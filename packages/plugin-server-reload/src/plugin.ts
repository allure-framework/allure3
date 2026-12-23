import type { Plugin, PluginContext } from "@allurereport/plugin-api";
import { type AllureStaticServer } from "@allurereport/static-server";

export class ServerReloadPlugin implements Plugin {
  constructor(
    readonly options: {
      server: AllureStaticServer;
      timeout?: number;
    },
  ) {}

  update = async (context?: Pick<PluginContext, "reportUuid">) => {
    const { server } = this.options;

    return context ? server.reload({ reportUuid: context.reportUuid }) : server.reload();
  };
}
