// `npm run stalwart`: the test server for `npm run dev:jmap`, until Ctrl+C.
import process from 'node:process';
import { startStalwart } from './stalwart.mjs';

const app = process.env.APP_URL || 'http://localhost:5173';
const server = await startStalwart({ publicUrl: app });
console.log(`Stalwart is on ${server.url}, reached by the browser through ${app}.`);
console.log('Test accounts, made up for this run only:');
for (const account of Object.values(server.accounts)) console.log(`  ${account.email}  ${account.password}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void server.destroy().then(() => process.exit(0)));
