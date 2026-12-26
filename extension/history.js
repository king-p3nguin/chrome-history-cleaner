import { createMatcher, redirectSources, ruleUrl } from './rules.js';
import { visitedUrls } from './visits.js';

const BLOCK = 50; // この件数ごとに、本当に消えたことを確かめて、進み具合を知らせる
const LIMIT = 5000; // 一度に渡す件数。5分たっても返事のない呼び出しがあると、Chromeに止められる
const MAX_ROUNDS = 3;

/** 履歴を、1つのURLにつき1件で返す。startTime は、省くと直近24時間になるので必ず渡す */
export async function readHistory(startTime = 0) {
  const items = await chrome.history.search({
    text: '', // 言葉で絞り込むと、エラーになったページなどが漏れる
    startTime,
    endTime: 8.64e15, // 省くと、時計のずれた端末から同期された「未来の」履歴が漏れる
    maxResults: 2 ** 31 - 1, // 省くと100件だけになる
  });
  // 自分でもChromeのAI機能でも開いたページは、同じURLが2件返る
  return [...new Map(items.map(item => [item.url, item])).values()];
}

const erase = urls => Promise.all(urls.map(url => chrome.history.deleteUrl({ url })));

/**
 * urls のうち、記録に残っているものを返す。履歴画面に出ないURLも分かる。
 * 調べずに deleteUrl に渡すと、同期がオンのときは、記録にないURLまで1件ずつGoogleのサーバーに送られる。
 */
async function findRecorded(urls) {
  const visits = await Promise.all(urls.map(url => chrome.history.getVisits({ url })));
  return urls.filter((_, i) => visits[i].length > 0);
}

/** hrefs の転送元を推測し、記録に残っているものを消して、そのURLを返す */
async function eraseSources(hrefs, rules) {
  const found = await findRecorded(redirectSources(hrefs, rules));
  await erase(found);
  return found;
}

/**
 * urls をその転送元と一緒に消して、見つかった転送元を返す。
 *
 * urls の削除は、1件ずつ待たずに先に渡す。渡し終えた分は、直後にChromeを閉じても処理が続く。
 * 転送元の候補は1ページに8つほどあり、調べるのに時間がかかるので、urls が消えていくのに合わせて調べる。
 */
async function eraseAll(urls, rules, onProgress) {
  async function eraseBlock(start) {
    const block = urls.slice(start, start + BLOCK);
    await Promise.all([
      erase(block),
      // deleteUrl は実際に消える前に完了を返す。順番に処理されるので、続けて渡した問い合わせに答えが来れば、消えている
      chrome.history.getVisits({ url: block[0] }),
    ]);
    onProgress(start + BLOCK);
    return eraseSources(block, rules);
  }

  const tasks = [eraseSources(rules.map(ruleUrl), rules)];
  for (let start = 0; start < urls.length; start += BLOCK) {
    if (start && start % LIMIT === 0) await Promise.all(tasks);
    tasks.push(eraseBlock(start));
  }
  return (await Promise.all(tasks)).flat();
}

/**
 * ルールに当てはまる履歴をすべて消す。
 * 呼び出し側が since の時点で対象のURL（known）を読み込み済みなら、増えた分だけを読み足す。
 *
 * 使うのは、URLが完全に一致する履歴だけを消す deleteUrl のみ。期間を指定する deleteRange は
 * 速いが、その間に見たほかのサイトの履歴まで消えるので使わない。
 */
export async function purge(rules, { known = [], since = 0, onProgress } = {}) {
  const startedAt = performance.now();
  const isTarget = createMatcher(rules);
  const removed = new Set();
  const hops = new Set();
  let kept;
  const recent = (await readHistory(since)).map(page => page.url);
  let urls = [...new Set([...known, ...recent])].filter(isTarget);

  for (let round = 0; round < MAX_ROUNDS; round++) {
    // 一覧に出ない転送用のURLは、控えから探す。控えは、本当に消えたときに visits.js が消す。
    // ここで先に消すと、途中でChromeが落ちたときに、残った分をもう見つけられない
    const listed = new Set(urls);
    const hidden = await findRecorded((await visitedUrls()).filter(url => isTarget(url) && !listed.has(url)));
    if (round > 0 && !urls.length && !hidden.length) break;
    const sources = await eraseAll([...urls, ...hidden], rules, done => {
      if (done <= urls.length) onProgress?.(done, urls.length);
    });
    for (const url of [...hidden, ...sources]) hops.add(url);
    for (const url of urls) removed.add(url);

    // 全体を読み直して、消し残しと、消している間に増えた分がないか確かめる
    const pages = await readHistory();
    urls = pages.map(page => page.url).filter(isTarget);
    kept = pages.length - urls.length;
  }

  for (const url of urls) removed.delete(url);
  return { removed: removed.size, hops: hops.size, left: urls.length, kept, ms: performance.now() - startedAt };
}

export const formatCount = n => `${n.toLocaleString('ja-JP')}件`;

/** purge の結果を伝える文 */
export function describeResult({ removed, hops, left, kept, ms }) {
  if (left) {
    return `${removed ? `${formatCount(removed)}を削除しましたが、` : ''}${formatCount(left)}が残っています。\n`
      + 'そのサイトのタブを閉じて、もう一度押してください。';
  }
  const rest = `\nほかの履歴 ${formatCount(kept)}はそのままです。`;
  if (removed) return `${formatCount(removed)}を削除しました（${(Math.max(ms, 100) / 1000).toFixed(1)}秒）。${rest}`;
  return (hops ? `履歴画面に出ない転送用のURLを ${formatCount(hops)}削除しました。` : '該当する履歴はありませんでした。') + rest;
}

/** purge が失敗した理由を伝える文 */
export const describeError = ({ message }) => /not allowed/.test(message)
  ? 'このChromeでは、管理者の設定で履歴の削除が禁止されています。'
  : `履歴を削除できませんでした: ${message}`;
