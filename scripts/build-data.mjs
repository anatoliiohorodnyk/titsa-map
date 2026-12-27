import { mkdir, writeFile } from 'node:fs/promises';
import { download } from './gtfs.mjs';
const data = await download();
const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
if (!data.trips.length || !Object.keys(data.dates).some(d => d >= today)) throw new Error('Розклад порожній або застарілий, не публікую');
const dir = new URL('../site/data/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL('gtfs.json', dir), JSON.stringify(data));
console.log('рейсів:', data.trips.length);
