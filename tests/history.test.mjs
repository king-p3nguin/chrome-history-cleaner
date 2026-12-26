// 実際のChromeでは再現しにくい場面を、にせの履歴で確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeError, describeResult, purge } from '../extension/history.js';
import { forgetGone, trackVisits, visitedUrls } from '../extension/visits.js';

const rules = [{ scope: 'host', host: 'target.test', port: '', path: '/', search: '', hash: '' }];

/**
 * urls が入った、にせの履歴を用意する。本物と同じで、頼まれた順に1つずつ処理し、deleteUrl は実際に消える前に完了を返す。
 * about:blank などの、履歴に残らないURLについての問い合わせにだけは、順番を待たずに答える。URLに付いたユーザー名とパスワードは、記録しない。
 * hidden は一覧に出ないURL。notes は、登録サイトを開いたときに取る控え。saved は、保存してある登録サイト。canDelete が false を返すURLは、消してもまた現れる。
 * whileWriting は、消えたと知らせたあと、消えたことをディスクに書き込む間に呼ぶ。
 */
function fakeHistory(urls, { hidden = [], notes = new Set(), saved = { rules }, canDelete = () => true, whileWriting = () => {} } = {}) {
  const history = new Set([...urls, ...hidden]);
  let queue = Promise.resolve();
  const inTurn = work => { queue = queue.then(work); return queue; };
  const event = () => {
    const listeners = new Set();
    return {
      addListener: listener => { listeners.add(listener); },
      removeListener: listener => { listeners.delete(listener); },
      fire: details => { for (const listener of listeners) listener(details); },
    };
  };
  const onVisited = event();
  const onVisitRemoved = event();
  globalThis.chrome = {
    history: {
      onVisited,
      onVisitRemoved,
      search: ({ maxResults = 100 }) => inTurn(() => [...history].filter(url => !hidden.includes(url)).slice(0, maxResults).map(url => ({ url }))),
      getVisits: async ({ url }) => (/^https?:/.test(new URL(url).protocol) ? inTurn(() => (history.has(url) ? [{}] : [])) : []),
      deleteUrl: async ({ url }) => {
        inTurn(() => {
          if (!canDelete(url) || !history.delete(url)) return;
          onVisitRemoved.fire({ urls: [url] });
          return whileWriting(url);
        });
      },
      addUrl: ({ url }) => inTurn(() => { history.add(url.replace(/\/\/[\w:]+@/, '//')); onVisited.fire({ url }); }),
    },
    storage: {
      onChanged: event(),
      local: {
        get: async () => ({ ...saved }),
        getKeys: async () => [...notes].map(url => `visited:${url}`),
        set: async items => { for (const key of Object.keys(items)) notes.add(key.replace('visited:', '')); },
        remove: async keys => { for (const key of keys) notes.delete(key.replace('visited:', '')); },
      },
    },
  };
  trackVisits();
  return history;
}

test('サイトのタブに開かれ続けて消しきれないときは、残っている件数を伝える', async () => {
  const history = fakeHistory(['https://target.test/1', 'https://target.test/again', 'https://other.test/'],
    { canDelete: url => !url.endsWith('/again') });
  const result = await purge(rules);
  assert.deepEqual([...history], ['https://target.test/again', 'https://other.test/']);
  assert.equal(describeResult(result), '1件を削除しましたが、1件が残っています。\nそのサイトのタブを閉じて、もう一度押してください。');
  assert.equal(describeResult(await purge(rules)), '1件が残っています。\nそのサイトのタブを閉じて、もう一度押してください。');
});

test('履歴がどれだけ多くても、1回で全部消える', async () => {
  const history = fakeHistory(Array.from({ length: 12010 }, (_, i) => `https://${i % 2 ? 'target' : 'other'}.test/${i}`), {
    hidden: ['http://target.test/1', 'http://target.test/11999', 'http://other.test/0', 'http://target.test/login'], // 転送元
    notes: new Set(['http://target.test/login']),
  });
  const steps = [];
  const result = await purge(rules, { onProgress: (done, total) => {
    steps.push(`${done}/${total}`);
    const left = [...history].filter(url => url.startsWith('https://target.test/')).length;
    assert.ok(left <= total - done, `${done}件目がまだ消えていない`);
  } });
  assert.equal([...history].filter(url => /^https?:\/\/other\.test\//.test(url)).length, 6006);
  assert.equal(history.size, 6006);
  assert.match(describeResult(result), /^6,005件を削除しました（.*秒）。\nほかの履歴 6,005件はそのままです。$/);
  assert.deepEqual(steps, Array.from({ length: 120 }, (_, i) => `${(i + 1) * 50}/6005`));
});

test('すぐにChromeを閉じても消えるように、5,000ページまでは、転送元を調べるより先に削除を渡し終える', async () => {
  const urls = Array.from({ length: 5000 }, (_, i) => `https://target.test/${i}`);
  const history = fakeHistory([...urls, 'https://other.test/'], { notes: new Set(urls) });
  const { getVisits } = chrome.history;
  const waiting = [];
  chrome.history.getVisits = query => new Promise(resolve => { waiting.push(() => resolve(getVisits(query))); }); // 答えが返る前に閉じられる
  const purging = purge(rules);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...history], ['https://other.test/']);
  assert.ok(waiting.length < 200, `それまでに${waiting.length}回問い合わせている`);
  chrome.history.getVisits = getVisits;
  for (const answer of waiting) answer();
  await purging;
});

test('途中でChromeが落ちても、もう一度押せば、履歴画面に出ない転送用のURLまで全部消える', async () => {
  const hops = Array.from({ length: 200 }, (_, i) => `https://target.test/login?code=${i}`);
  const notes = new Set(hops);
  let left = 100; // 100件消したところで落ちる
  const history = fakeHistory(['https://target.test/', 'https://other.test/'], { hidden: hops, notes, canDelete: () => left-- > 0 });
  await purge(rules);
  assert.equal(history.size, 102);
  left = Infinity;
  await purge(rules);
  assert.deepEqual([...history], ['https://other.test/']);
  assert.deepEqual([...notes], []);
});

test('消えたことがディスクに書き込まれるまでは、控えを消さない（その前にChromeが落ちると、URLは元に戻る）', async () => {
  const hops = ['https://target.test/login', 'https://target.test/callback'];
  const notes = new Set(hops);
  const forgotten = [];
  const whileWriting = async url => {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (hops.includes(url) && !notes.has(url)) forgotten.push(url);
  };
  fakeHistory(['https://target.test/'], { hidden: hops, notes, whileWriting });
  await purge(rules);
  assert.deepEqual(forgotten, []);
  assert.deepEqual([...notes], [], '書き込まれたら消す');
});

test('拡張機能の外でまとめて消えたURLの控えも、全部消す', async () => {
  const urls = Array.from({ length: 5 }, (_, i) => `https://target.test/${i}`);
  const notes = new Set(urls);
  fakeHistory([], { notes });
  const { remove } = chrome.storage.local;
  chrome.storage.local.remove = async keys => { // 控えを消している最中にも、続きが消える
    chrome.storage.local.remove = remove;
    chrome.history.onVisitRemoved.fire({ urls: [urls[3]] });
    await remove(keys);
  };
  // 何度か開いたURLの、一部の訪問だけが消えたときは、urls が空になる
  for (const some of [[], urls.slice(0, 2), [urls[2]]]) chrome.history.onVisitRemoved.fire({ urls: some });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...notes], [urls[4]]);
});

test('URLに付いたユーザー名とパスワードは、控えに残さない', async () => {
  const notes = new Set();
  const history = fakeHistory(['https://other.test/'], { notes });
  for (const url of ['https://taro:secret@target.test/login?to=a@b#c@d', 'https://taro@target.test/', 'https://target.test/@taro']) chrome.history.addUrl({ url });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...notes], ['https://target.test/login?to=a@b#c@d', 'https://target.test/', 'https://target.test/@taro']);
  await purge(rules);
  assert.deepEqual([...history], ['https://other.test/']);
  assert.deepEqual([...notes], []);
});

test('止まっていた background.js を動かした通知も、逃さずに控える', async () => {
  const notes = new Set();
  fakeHistory([], { notes });
  chrome.history.onVisited.fire({ url: 'https://target.test/login' }); // 動き出してすぐに届く
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...notes], ['https://target.test/login']);
});

test('動き出した直後に最初のサイトが登録されても、控えを取り始める', async () => {
  const notes = new Set();
  const saved = { rules: [] };
  fakeHistory([], { notes, saved });
  saved.rules = rules; // 「登録サイトはない」という答えが返ってくる前に、登録される
  chrome.storage.onChanged.fire({ rules: { newValue: rules } });
  await new Promise(resolve => setImmediate(resolve));
  chrome.history.onVisited.fire({ url: 'https://target.test/login' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...notes], ['https://target.test/login']);
});

test('控えを取り終わる前に消えたURLの控えは、残らない', async () => {
  const notes = new Set();
  fakeHistory([], { notes });
  const { get } = chrome.storage.local;
  chrome.storage.local.get = async defaults => {
    await new Promise(resolve => setTimeout(resolve, 20));
    return get(defaults);
  };
  for (const url of ['https://target.test/stays', 'https://target.test/login']) chrome.history.addUrl({ url });
  chrome.history.deleteUrl({ url: 'https://target.test/login' });
  await new Promise(resolve => setImmediate(resolve)); // 通知が全部届く
  assert.deepEqual(await visitedUrls(), ['https://target.test/stays']); // 順番に処理されるので、答えは、控えを取り終わってから来る
});

test('控えを消すのに時間がかかっても、その間にまた開かれた転送用のURLを見失わない', async () => {
  const hop = 'https://target.test/login';
  const notes = new Set([hop]);
  const history = fakeHistory(['https://target.test/', 'https://other.test/'], { hidden: [hop], notes });
  for (const [api, name, ms] of [[chrome.storage.local, 'remove', 20], [chrome.history, 'search', 50]]) {
    const call = api[name];
    api[name] = async details => {
      await new Promise(resolve => setTimeout(resolve, ms));
      return call(details);
    };
  }
  let visits = 1;
  chrome.history.onVisitRemoved.addListener(({ urls }) => { // 消えるたびに、すぐまた開かれる
    if (urls.includes(hop) && visits++ < 3) chrome.history.addUrl({ url: 'https://taro:secret@target.test/login' });
  });
  await purge(rules);
  assert.deepEqual([...history], ['https://other.test/']);
  assert.deepEqual(await visitedUrls(), []);
});

test('控えを1度読めなくても、もう一度押せば消える', async () => {
  const history = fakeHistory(['https://target.test/', 'https://other.test/']);
  const { getKeys } = chrome.storage.local;
  chrome.storage.local.getKeys = async () => { throw new Error('失敗'); };
  await assert.rejects(purge(rules), /失敗/);
  chrome.storage.local.getKeys = getKeys;
  await purge(rules);
  assert.deepEqual([...history], ['https://other.test/']);
});

test('Chromeを閉じる途中で消えたURLの控えは、次に起動したときに消す', async () => {
  const notes = new Set(['https://target.test/gone', 'https://target.test/login']);
  fakeHistory(['https://other.test/'], { hidden: ['https://target.test/login'], notes });
  await forgetGone();
  assert.deepEqual([...notes], ['https://target.test/login']);
});

test('消し終わる間際に、転送用のURLがまた開かれても消す', async () => {
  const hop = 'https://target.test/login';
  const notes = new Set([hop]);
  const history = fakeHistory(['https://target.test/', 'https://other.test/'], { hidden: [hop], notes });
  const { search } = chrome.history;
  let reads = 0;
  chrome.history.search = query => {
    if (++reads === 2) chrome.history.addUrl({ url: hop }); // 消したあと、読み直す直前
    return search(query);
  };
  await purge(rules);
  assert.deepEqual([...history], ['https://other.test/']);
  assert.deepEqual([...notes], []);
});

test('履歴が増えても、一度に渡す数は増えない（増えすぎると、Chromeが固まったり、途中で止められたりする）', async () => {
  const measure = async length => {
    fakeHistory(Array.from({ length }, (_, i) => `https://target.test/${i}`));
    let running = 0;
    let most = 0;
    for (const name of ['deleteUrl', 'getVisits']) {
      const call = chrome.history[name];
      chrome.history[name] = details => {
        most = Math.max(most, ++running);
        return call(details).finally(() => { running--; });
      };
    }
    await purge(rules);
    return most;
  };
  assert.equal(await measure(20000), await measure(10000));
});

test('画面から渡された一覧に関係のないURLが混ざっていても、消さない', async () => {
  const history = fakeHistory(['https://target.test/', 'https://other.test/']);
  const result = await purge(rules, { known: ['https://target.test/', 'https://other.test/'], since: Date.now() });
  assert.deepEqual([...history], ['https://other.test/']);
  assert.equal(describeResult({ ...result, ms: 0 }), '1件を削除しました（0.1秒）。\nほかの履歴 1件はそのままです。');
});

test('同じURLが2件返ってきても、1件と数える', async () => {
  fakeHistory(['https://target.test/', 'https://other.test/']);
  const { search } = chrome.history;
  chrome.history.search = async query => (await search(query)).flatMap(item => [item, item]);
  assert.match(describeResult(await purge(rules)), /^1件を削除しました（.*秒）。\nほかの履歴 1件はそのままです。$/);
});

test('消すものがないとき（消えたURLの控えだけが残っていても、数えない）', async () => {
  fakeHistory(['https://other.test/'], { notes: new Set(['https://target.test/gone']) });
  assert.equal(describeResult(await purge(rules)), '該当する履歴はありませんでした。\nほかの履歴 1件はそのままです。');
});

test('履歴画面に出ない転送元だけが残っているとき', async () => {
  const history = fakeHistory(['https://other.test/'], { hidden: ['http://target.test/', 'http://other.test/'] });
  assert.equal(describeResult(await purge(rules)), '履歴画面に出ない転送用のURLを 1件削除しました。\nほかの履歴 1件はそのままです。');
  assert.deepEqual([...history], ['https://other.test/', 'http://other.test/']);
});

test('失敗の理由が分からないときは、Chromeのメッセージをそのまま伝える', () => {
  assert.equal(describeError(new Error('Something.')), '履歴を削除できませんでした: Something.');
});
