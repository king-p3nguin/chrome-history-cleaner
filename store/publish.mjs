// 新しいバージョンをChromeウェブストアに送り、審査に出す: node store/publish.mjs ZIPの場所
// 最初の提出と、掲載情報の変更は、APIではできないのでダッシュボードで行う
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const { CWS_API = 'https://chromewebstore.googleapis.com', CWS_TOKEN, CWS_PUBLISHER_ID, CWS_ITEM_ID } = process.env;

async function call(method, version, action, body) {
  const url = `${CWS_API}/${version}/publishers/${CWS_PUBLISHER_ID}/items/${CWS_ITEM_ID}:${action}`;
  const response = await fetch(url, { method, headers: { authorization: `Bearer ${CWS_TOKEN}` }, body });
  const answer = await response.text();
  console.log(`${action}: ${response.status} ${answer}`); // 断られたときの理由も、ここに出る
  if (!response.ok) throw new Error(`ストアに断られました: ${action}`);
  return JSON.parse(answer);
}

let { uploadState } = await call('POST', 'upload/v2', 'upload', readFileSync(process.argv[2]));
while (uploadState === 'IN_PROGRESS') {
  await sleep(2000);
  ({ lastAsyncUploadState: uploadState } = await call('GET', 'v2', 'fetchStatus'));
}
if (uploadState !== 'SUCCEEDED') throw new Error(`ZIPを受け付けてもらえませんでした: ${uploadState}`);
await call('POST', 'v2', 'publish');
