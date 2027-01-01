export interface TestAccount {
  name: string;
  email: string;
  password: string;
}
export function arrive(url: string, account: TestAccount, subject: string): Promise<void>;
export function stateOf(url: string, account: TestAccount): Promise<{ emails: string; threads: string; mailboxes: [string, number, number][] }>;
