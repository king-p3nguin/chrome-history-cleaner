// 登録サイトで開かれたURLの控え。
//
// ログイン処理の途中のような転送用のURLは、履歴画面にも history.search にも出てこない。
// それでも記録には残り、アドレスバーの候補に出る。URLを知る方法は開かれた瞬間の通知しか
// ないので、登録サイトの分だけ控えておき、削除のときに一緒に消す。
// 控えはこの端末の中だけに置き、履歴から消えたURLは控えからも消す。

import { createMatcher, withoutLogin } from './rules.js';

const PREFIX = 'visited:';

let queue = Promise.resolve();
/** 控えの読み書きを、頼まれた順に1つずつ行う。順番が入れ替わると、消えてすぐにまた開かれたURLの控えが残らない */
function inTurn(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

async function readAll() {
  const keys = await chrome.storage.local.getKeys();
  return keys.filter(key => key.startsWith(PREFIX)).map(key => key.slice(PREFIX.length));
}
const remove = urls => chrome.storage.local.remove(urls.map(url => PREFIX + url));

/** 控えのうち、choose が選んだものを消す */
const forget = choose => inTurn(async () => remove(await choose(await readAll())));

export const visitedUrls = () => inTurn(readAll);

/** 控えのうち、もう履歴にないものを消す。削除の途中でChromeを閉じると、消えたという通知を受け取れずに残る */
export const forgetGone = () => forget(async urls => {
  const visits = await Promise.all(urls.map(url => chrome.history.getVisits({ url })));
  return urls.filter((_, i) => !visits[i].length);
});

const removed = new Set(); // 消えたと知らされて、控えをまだ消していないURL

/**
 * 消えたと知らされたURLの控えを消す。url は、そのうちの1つ。
 * 通知は、消えたことがディスクに書かれる前に届く。すぐに控えを消すと、そこでChromeが落ちたときに、
 * 元に戻ったURLをもう見つけられない。履歴への頼みは順番に処理されるので、続けて渡した問い合わせに
 * 答えが来れば、それまでに知らされた分は書き終わっている（about:blank などには、順番を待たずに答えが来る）。
 */
async function forgetRemoved(url) {
  await chrome.history.getVisits({ url });
  const urls = [...removed];
  removed.clear();
  await inTurn(() => remove(urls));
}

function onVisited(details) {
  const url = withoutLogin(details.url); // 通知のURLには、名前とパスワードが付いたままのことがある
  removed.delete(url); // また開かれたので、控えを残す
  inTurn(async () => {
    const { rules } = await chrome.storage.local.get({ rules: [] });
    if (createMatcher(rules)(url)) await chrome.storage.local.set({ [PREFIX + url]: true });
  });
}

function onVisitRemoved({ allHistory, urls }) {
  if (allHistory) return forget(all => all);
  if (urls.length && !removed.size) forgetRemoved(urls[0]); // 続けて消えた分は、まとめて消す
  for (const url of urls) removed.add(url);
}

function setListening(isOn) {
  const change = isOn ? 'addListener' : 'removeListener';
  chrome.history.onVisited[change](onVisited);
  chrome.history.onVisitRemoved[change](onVisitRemoved);
}

/**
 * 開かれたURLと消えたURLの通知を、登録サイトがあるときだけChromeから受け取る。同意してもらう前は、登録サイトがない。
 *
 * background.js は、止まっていても、通知が届くと動き出す。すぐに受け取る用意をしないとその通知を逃すので、
 * 登録サイトがあるかどうかは、用意をしてから調べる。
 */
async function listenIfNeeded() {
  setListening(true);
  const { rules } = await chrome.storage.local.get({ rules: [] });
  setListening(rules.length > 0);
}

/** 控えを取り始める */
export function trackVisits() {
  listenIfNeeded();
  chrome.storage.onChanged.addListener(({ rules }) => {
    if (!rules) return;
    listenIfNeeded();
    const isTarget = createMatcher(rules.newValue ?? []);
    forget(urls => urls.filter(url => !isTarget(url)));
  });
}
