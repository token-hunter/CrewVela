import type { RoundtableAgent, RoundtableClient, RoundtableModelOptions } from "./roundtableModel";

const freshForMs = 60_000;
const retryAfterMs = 5_000;
const maxEntries = 48;

interface Entry {
  options?: RoundtableModelOptions;
  failed?: true;
  checkedAt?: number;
  pending?: Promise<void>;
}

class ModelCatalog {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly client: RoundtableClient) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  read(agent: RoundtableAgent, model?: string) {
    return this.entries.get(JSON.stringify([agent, model]));
  }

  load(agent: RoundtableAgent, model?: string, retry = false) {
    const key = JSON.stringify([agent, model]);
    const previous = this.entries.get(key);
    if (previous?.pending) return previous.pending;
    const age = Date.now() - (previous?.checkedAt ?? 0);
    if (!retry && previous && age < (previous.failed ? retryAfterMs : freshForMs)) return;

    const pending = Promise.resolve()
      .then(() => this.client.modelOptions(agent, model))
      .then(
        options => this.publish(key, { options, checkedAt: Date.now() }),
        () => this.publish(key, { options: previous?.options, checkedAt: Date.now(), failed: true }),
      );
    this.publish(key, { options: previous?.options, pending });
    return pending;
  }

  private publish(key: string, entry: Entry) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > maxEntries) {
      const older = Array.from(this.entries).find(([candidate, value]) => candidate !== key && !value.pending);
      if (older) this.entries.delete(older[0]);
    }
    for (const listener of this.listeners) listener();
  }
}

const catalogs = new WeakMap<RoundtableClient, ModelCatalog>();

export function roundtableModelCatalog(client: RoundtableClient) {
  let catalog = catalogs.get(client);
  if (!catalog) {
    catalog = new ModelCatalog(client);
    catalogs.set(client, catalog);
  }
  return catalog;
}
