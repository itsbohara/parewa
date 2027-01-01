export type ListState = 'normal' | 'loading' | 'empty' | 'error' | 'large';
export type EncryptionScenario = 'off' | 'locked' | 'unlocked';

/** Conditions the state switcher can turn on. They can be combined. */
export interface Scenario {
  list: ListState;
  encryption: EncryptionScenario;
  offline: boolean;
  sendFails: boolean;
  wrongPassword: boolean;
  attachmentErrors: boolean;
  quotaNearlyFull: boolean;
  longContent: boolean;
}

export const defaultScenario: Scenario = {
  list: 'normal',
  encryption: 'off',
  offline: false,
  sendFails: false,
  wrongPassword: false,
  attachmentErrors: false,
  quotaNearlyFull: false,
  longContent: false,
};

const lists: readonly string[] = ['loading', 'empty', 'error', 'large'];
const encryptions: readonly string[] = ['locked', 'unlocked'];
const flags = ['offline', 'sendFails', 'wrongPassword', 'attachmentErrors', 'quotaNearlyFull', 'longContent'] as const;

/** `?state=offline,locked` in the address, so a state can be linked to. */
export function parseScenario(value: string | null): Scenario {
  const scenario = { ...defaultScenario };
  for (const part of (value ?? '').split(',')) {
    if (lists.includes(part)) scenario.list = part as ListState;
    if (encryptions.includes(part)) scenario.encryption = part as EncryptionScenario;
    const flag = flags.find((name) => name === part);
    if (flag) scenario[flag] = true;
  }
  return scenario;
}

export function formatScenario(scenario: Scenario): string {
  return [
    ...(scenario.list === 'normal' ? [] : [scenario.list]),
    ...(scenario.encryption === 'off' ? [] : [scenario.encryption]),
    ...flags.filter((name) => scenario[name]),
  ].join(',');
}
