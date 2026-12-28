import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE || import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const runsFlag = args.indexOf('--runs');
const runs = runsFlag >= 0 ? Number(args[runsFlag + 1]) : 10;
const countArgs = runsFlag >= 0 ? args.slice(0, runsFlag) : args;
const counts = countArgs.length ? countArgs.map(Number) : [5, 10, 15, 20];
if (!Number.isInteger(runs) || runs < 1 || counts.some((n) => !Number.isInteger(n) || n < 1 || n > 20)) {
    console.error('usage: node bench/web_bench.mjs [counts...] [--runs N]');
    process.exit(1);
}
const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.wasm': 'application/wasm',
    '.ktx2': 'application/octet-stream',
};
const server = http.createServer((req, res) => {
    let requestPath;
    try {
        requestPath = decodeURIComponent((req.url || '/').split('?')[0]);
    } catch {
        res.writeHead(400);
        res.end('bad request');
        return;
    }
    const file = path.resolve(ROOT, `.${requestPath === '/' ? '/bench/web_bench.html' : requestPath}`);
    if (!file.startsWith(ROOT + path.sep)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
    }
    try {
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
        res.end(data);
    } catch {
        res.writeHead(404);
        res.end('not found');
    }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const launch = { headless: true };
if (process.env.CHROME_PATH) launch.executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
const lines = [];
page.on('console', (message) => lines.push(message.text()));
page.on('pageerror', (error) => lines.push(`PAGEERROR: ${error.message}`));
let failed = false;
try {
    await page.goto(`http://127.0.0.1:${port}/bench/web_bench.html`);
    const info = await page.evaluate(() => window.initModule());
    console.log('module:', JSON.stringify(info));
    const results = await page.evaluate(([c, r]) => window.runBench(c, r), [counts, runs]);
    console.log('\ncount | avg pipeline | per file | min | max | verify');
    for (const result of results) {
        console.log(
            `${String(result.count).padEnd(5)} | ${result.avgMs.toFixed(2).padEnd(12)} | ${result.perFileMs.toFixed(3).padEnd(8)} | ` +
            `${result.minMs.toFixed(2).padEnd(5)} | ${result.maxMs.toFixed(2).padEnd(5)} | ${result.verify.ok ? 'OK' : 'FAIL ' + JSON.stringify(result.verify)}`,
        );
        if (!result.verify.ok) failed = true;
    }
    if (lines.some((line) => line.startsWith('PAGEERROR'))) {
        console.error('--- page errors ---\n' + lines.join('\n'));
        failed = true;
    }
} finally {
    await browser.close();
    server.close();
}
if (failed) process.exitCode = 1;
