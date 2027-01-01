import type { TestAccount } from './seed.mjs';

export function startStalwart(options?: { port?: number; publicUrl?: string; redirectUris?: string[]; bulk?: number; webUi?: boolean; relayPort?: number }): Promise<{
  url: string;
  accounts: { asha: TestAccount; bikash: TestAccount };
  log(): string;
  start(): Promise<void>;
  stop(): Promise<void>;
  destroy(): Promise<void>;
}>;
