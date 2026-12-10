import type { Connector, ConnectorLoader, ConnectorPlugin } from "./types";

export class ConnectorRegistry {
  private readonly loaders = new Map<string, ConnectorLoader>();
  private readonly loaded = new Map<string, Promise<Connector>>();

  constructor(plugins: ConnectorPlugin[] = []) {
    for (const plugin of plugins) this.register(plugin.id, plugin.load);
  }

  register(id: string, load: ConnectorLoader) {
    if (!/^[a-z][a-z0-9-]*$/.test(id)) {
      throw new Error(`Invalid connector id: ${id}.`);
    }
    if (this.loaders.has(id)) throw new Error(`Connector ${id} is already registered.`);
    this.loaders.set(id, load);
  }

  list() {
    return [...this.loaders.keys()].sort();
  }

  async get(id: string): Promise<Connector> {
    const load = this.loaders.get(id);
    if (!load) throw new Error(`Connector ${id} is not registered.`);

    let connectorPromise = this.loaded.get(id);
    if (!connectorPromise) {
      connectorPromise = load().then((connector) => {
        if (connector.id !== id) {
          throw new Error(`Connector loader ${id} returned ${connector.id}.`);
        }
        return connector;
      });
      this.loaded.set(id, connectorPromise);
      void connectorPromise.catch(() => this.loaded.delete(id));
    }
    return connectorPromise;
  }
}
