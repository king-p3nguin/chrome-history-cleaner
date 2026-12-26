import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { buffer } from 'node:stream/consumers';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PUBLISH = fileURLToPath(new URL('../store/publish.mjs', import.meta.url));
const FILE = fileURLToPath(new URL('../extension/icons/128.png', import.meta.url)); // ZIPの代わり

/** answers を順に返す、にせのストアに送る。受け取った頼みと、終了コードを返す */
async function publish(answers) {
  const requests = [];
  const store = http.createServer(async (request, response) => {
    requests.push(`${request.method} ${request.url} ${request.headers.authorization}`);
    const body = await buffer(request);
    if (request.url.endsWith(':upload') && !body.equals(readFileSync(FILE))) requests.push('ZIPの中身が違う');
    const [status, answer] = answers.shift() ?? [500, {}]; // 余計な頼みにも答えないと、送った側が何分も待つ
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  await once(store.listen(0, '127.0.0.1'), 'listening');
  const { port } = store.address();
  const env = { ...process.env, CWS_API: `http://127.0.0.1:${port}`, CWS_TOKEN: 'token', CWS_PUBLISHER_ID: 'me', CWS_ITEM_ID: 'item' };
  const [code] = await once(spawn(process.execPath, [PUBLISH, FILE], { env, stdio: 'ignore' }), 'exit');
  store.close();
  return { requests, code };
}

const UPLOAD = 'POST /upload/v2/publishers/me/items/item:upload Bearer token';
const STATUS = 'GET /v2/publishers/me/items/item:fetchStatus Bearer token';
const SUBMIT = 'POST /v2/publishers/me/items/item:publish Bearer token';

test('ストアに送り、受け付けが終わってから審査に出す', async () => {
  assert.deepEqual(await publish([[200, { uploadState: 'SUCCEEDED' }], [200, { state: 'PENDING_REVIEW' }]]),
    { requests: [UPLOAD, SUBMIT], code: 0 });
  assert.deepEqual(await publish([[200, { uploadState: 'IN_PROGRESS' }], [200, { lastAsyncUploadState: 'IN_PROGRESS' }],
    [200, { lastAsyncUploadState: 'SUCCEEDED' }], [200, { state: 'PENDING_REVIEW' }]]),
  { requests: [UPLOAD, STATUS, STATUS, SUBMIT], code: 0 });
});

test('ストアに断られたら、審査に出さずに失敗で終わる', async () => {
  assert.deepEqual(await publish([[400, { error: { status: 'FAILED_PRECONDITION' } }]]), { requests: [UPLOAD], code: 1 }); // 前の審査が終わっていない
  assert.deepEqual(await publish([[200, { uploadState: 'FAILED' }]]), { requests: [UPLOAD], code: 1 });
  assert.deepEqual(await publish([[200, { uploadState: 'IN_PROGRESS' }], [200, { lastAsyncUploadState: 'FAILED' }]]), { requests: [UPLOAD, STATUS], code: 1 });
  assert.deepEqual(await publish([[200, { uploadState: 'SUCCEEDED' }], [403, {}]]), { requests: [UPLOAD, SUBMIT], code: 1 });
});
