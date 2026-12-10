import { ConnectorRegistry } from "./registry";

export const connectorRegistry = new ConnectorRegistry([
  {
    id: "download",
    load: async () => (await import("./download/index")).downloadConnector,
  },
  {
    id: "webhook",
    load: async () => (await import("./webhook/index")).webhookConnector,
  },
  {
    id: "rest",
    load: async () => (await import("./rest/index")).restConnector,
  },
  {
    id: "email",
    load: async () => (await import("./email/index")).emailConnector,
  },
  {
    id: "google-sheets",
    load: async () => (await import("./google-sheets/index")).googleSheetsConnector,
  },
]);
