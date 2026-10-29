import { fileURLToPath } from 'node:url';
import { RevitBroker } from './broker.mjs';
export const broker = new RevitBroker(fileURLToPath(new URL('../', import.meta.url)));
