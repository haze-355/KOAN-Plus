/// <reference types="vite/client" />

declare const chrome: {
  runtime: {
    connect(options: { name: string }): {
      postMessage(message: unknown): void;
      disconnect(): void;
      onMessage: { addListener(listener: (result: unknown) => void): void };
      onDisconnect: { addListener(listener: () => void): void };
    };
    sendMessage(message: unknown): Promise<unknown>;
    getURL(path: string): string;
  };
  permissions?: {
    getAll(): Promise<{ data_collection?: string[] }>;
    contains?(details: { origins?: string[] }): Promise<boolean>;
    request(details: { data_collection?: string[]; origins?: string[] }): Promise<boolean>;
  };
  storage?: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(values: Record<string, unknown>): Promise<void>;
    };
    onChanged: {
      addListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void;
      removeListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void;
    };
  };
};

declare const browser: Pick<typeof chrome, "storage">;
