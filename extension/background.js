import { describeError, describeResult, purge } from './history.js';
import { forgetGone, trackVisits } from './visits.js';

const BADGE_MS = 5000;
const screens = new Set(); // 削除が終わるのを待っている画面
let badgeTimer;

function showBadge(text, title = chrome.runtime.getManifest().name) {
  clearTimeout(badgeTimer);
  chrome.action.setBadgeText({ text });
  chrome.action.setTitle({ title });
}

// 削除は1つずつ順に行う。前回の削除が途中で止められていると「…」が残っているので、まずそれを消す
let latest = chrome.action.getBadgeText({}).then(text => { if (text === '…') showBadge(''); });

let removedAt = 0; // 最後に履歴が消えた時刻
chrome.history.onVisitRemoved.addListener(() => { removedAt = Date.now(); });

function reportProgress(done, total) {
  for (const port of screens) port.postMessage({ done, total });
}

/**
 * 削除を実行する。続けて押されたときは、前の削除が終わってから次を始める。
 * 画面が読み込んだ一覧（known）は、そのあとに履歴が消えていたら使わない。もう無いページまで数えてしまう。
 */
function run(rules, { known, since } = {}) {
  latest = latest.catch(() => {}).then(async () => {
    showBadge('…');
    try {
      const result = await purge(rules, { ...(since > removedAt && { known, since }), onProgress: reportProgress });
      const count = result.removed > 999 ? '999+' : `${result.removed}`;
      showBadge(result.left ? '!' : count, describeResult(result));
      // 「!」は見落とさないよう、次の削除まで出しておく
      if (!result.left) badgeTimer = setTimeout(showBadge, BADGE_MS, '');
      return result;
    } catch (error) {
      showBadge('!', describeError(error));
      throw error;
    }
  });
  return latest;
}

// 画面から。途中で画面が閉じられても、削除は最後まで続ける
chrome.runtime.onConnect.addListener(port => {
  screens.add(port);
  port.onDisconnect.addListener(() => screens.delete(port));
  const send = message => { if (screens.has(port)) port.postMessage(message); };

  port.onMessage.addListener(({ rules, known, since }) => {
    // rules が空なら、もう始まっている削除の結果だけを伝える
    (rules.length ? run(rules, { known, since }) : latest).then(
      result => send({ result }),
      error => send({ error: describeError(error) }),
    );
  });
});

// 「アイコンをクリックするだけで登録サイトの履歴を削除する」がオンのとき
let isClicked = false;
chrome.action.onClicked.addListener(async () => {
  if (isClicked) return; // ダブルクリックの2回目。消した件数を「0」で上書きしない
  isClicked = true;
  try {
    await latest.catch(() => {}); // 前の削除を待つ間に登録を解除されたサイトは、消さない
    const { rules = [] } = await chrome.storage.local.get('rules');
    if (rules.length) await run(rules).catch(() => {}); // 失敗の理由は、run がアイコンに出している
    else await chrome.runtime.openOptionsPage();
  } finally {
    setTimeout(() => { isClicked = false; }, 500);
  }
});

async function applyClickMode() {
  const { oneClick = false } = await chrome.storage.local.get('oneClick');
  await chrome.action.setPopup({ popup: oneClick ? '' : 'popup.html' });
}

// setPopup の設定はChromeの再起動や拡張機能の無効化で消えるので、起動するたびに設定し直す
applyClickMode();
chrome.runtime.onStartup.addListener(forgetGone); // これがあるので、Chromeの起動時にこのファイルが動き出す
chrome.storage.onChanged.addListener(({ oneClick }) => { if (oneClick) applyClickMode(); });

trackVisits();
