import { ConnectorRegistry } from "./registry";

export const connectorRegistry = new ConnectorRegistry([
  {
    id: "download",
    load: async () => (await import("./download/index")).downloadConnector,
  },
]);
