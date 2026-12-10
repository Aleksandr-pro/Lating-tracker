import { readFileSync, writeFileSync } from 'node:fs';
let s = readFileSync('wrangler.jsonc', 'utf8');
s = s.replace('"SCHOOL_NAME": "Моя школа"', '"SCHOOL_NAME": "ХУК-СРАБОТАЛ"');
writeFileSync('wrangler.jsonc', s);
console.log('hook patched');
