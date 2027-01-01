export function startRelay(port: number): Promise<{ taken: { to: string[]; data: string }[]; close(): Promise<void> }>;
