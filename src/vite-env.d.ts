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
};
