import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { launch, sleep, startSites, until } from './chrome.mjs';

const site = (host, scope = 'host') => ({ scope, host, port: '', path: '/', search: '', hash: '' });
const series = (n, make) => Array.from({ length: n }, (_, i) => make(i));

const isListening = chrome => chrome.runInWorker(() => chrome.history.onVisited.hasListeners() || chrome.history.onVisitRemoved.hasListeners());
/** サイトを登録する。開かれたURLの控えは、登録サイトがあるときだけ取るので、その用意ができるのを待つ */
const register = async (chrome, rules) => {
  await chrome.runInWorker(rules => chrome.storage.local.set({ rules }), rules);
  await until(async () => (await isListening(chrome)) === (rules.length > 0), '控えを取る用意');
};
const addUrls = (page, urls) => page.run(async urls => {
  await Promise.all(urls.map(url => chrome.history.addUrl({ url })));
  // 存在しないURLの削除は何も消さず、書き込みの確定だけを起こす。データベースを直接読む前に必要
  await chrome.history.deleteUrl({ url: 'https://nothing.test/' });
  await chrome.history.search({ text: '' });
}, urls);
const listHistory = page => page.run(async () =>
  (await chrome.history.search({ text: '', startTime: 0, maxResults: 0 })).map(item => item.url).filter(url => url.startsWith('http')).sort());

const click = (page, selector) => page.run(selector => {
  document.querySelector(selector).focus();
  document.querySelector(selector).click();
}, selector);
/** 入力欄に text を入れる。scope を渡すと、消す範囲も選ぶ */
const type = (page, text, scope) => page.run((text, scope) => {
  const input = document.getElementById('site');
  input.value = text;
  input.dispatchEvent(new Event('input'));
  if (scope) document.querySelector(`#scopes input[value=${scope}]`).click();
}, text, scope);
const readTexts = (page, selector) => page.run(selector => [...document.querySelectorAll(selector)].map(node => node.textContent), selector);
const readScope = page => page.run(() => document.querySelector('#scopes input:checked').value);
const readNotes = page => page.run(async () =>
  (await chrome.storage.local.getKeys()).filter(key => key.startsWith('visited:')).map(key => key.slice('visited:'.length)).sort());
const waitForTexts = (page, selector, texts) =>
  until(async () => (await readTexts(page, selector)).join() === texts.join(), `${selector}: ${texts}`);
const waitForBadge = (page, text) => until(() => page.run(async text => await chrome.action.getBadgeText({}) === text, text), `アイコンの表示: ${text}`);
const readTitle = page => page.run(() => chrome.action.getTitle({})); // アイコンにマウスを乗せると出る文
const waitForStatus = async (page, pattern) => {
  let text;
  await until(async () => {
    [text] = await readTexts(page, '#status');
    return pattern.test(text);
  }, pattern).catch(({ message }) => { throw new Error(`${message}（最後の表示: ${text}）`); });
  return text;
};

/** 一時プロフィールのChromeを用意してテストを走らせ、必ず片付ける。agreed: false を渡すと、まだ同意していない状態から始める */
const scenario = (name, options, body) => test(name, { timeout: 300000 }, async t => {
  const sites = await startSites(options.routes);
  t.after(() => sites.close());
  const starting = launch({ port: sites.port, preferences: options.preferences });
  t.after(() => starting.then(chrome => chrome.dispose(), () => {})); // 起動の途中で時間切れになっても片付ける
  const chrome = await starting;
  if (options.agreed !== false) await chrome.runInWorker(() => chrome.storage.local.set({ agreed: true }));
  await body(chrome);
});

describe('実際のChromeでの動作', { concurrency: 3 }, () => {
  scenario('登録サイトの記録だけが消え、ほかのサイトの記録は1行も変わらない', {
    routes: {
      'target.test/': 'http://www.target.test/',
      'www.target.test/login?code=1': 'http://www.target.test/home',
      'www.target.test/js': '<title>js</title><script>location.replace("/after-js")</script>',
      'www.target.test/denied': 403,
      'short.test/abc': 'http://www.target.test/from-short',
      'other.test/embed': '<title>embed</title><iframe src="http://www.target.test/frame"></iframe>',
      'www.target.test/to-other': 'http://other.test/from-target',
    },
  }, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('second.test')]); // 登録サイトがないと、ページを開いていても background.js が30秒ほどで止まり、遅いパソコンでは次の登録に失敗する
    const tab = await chrome.open('about:blank');
    for (const url of ['http://target.test/', 'http://other.test/typed']) await tab.visit(url, 'typed');
    for (const url of ['http://www.target.test/denied', 'http://short.test/abc', 'http://other.test/embed', 'http://mail.target.test/',
      'http://nottarget.test/', 'http://search.test/?q=target.test', 'http://target.test.evil.test/']) await tab.visit(url);
    await addUrls(page, [...series(60, i => `https://www.target.test/item/${i}`), 'https://second.test/']);
    await register(chrome, [site('target.test'), site('second.test')]);
    // 履歴画面に出ず、推測もできない転送元は、登録したあとに開いた分だけ消せる
    for (const url of ['http://www.target.test/login?code=1', 'http://taro:secret@www.target.test/to-other', 'http://www.target.test/js']) await tab.visit(url);
    await until(() => tab.run(() => location.pathname === '/after-js').catch(() => false), 'JavaScriptによる転送');
    await addUrls(page, series(300, i => `https://site${i % 40}.test/page/${i}?from=target.test`));

    const isTarget = row => ['target.test', 'www.target.test', 'second.test'].includes(new URL(row.url).hostname);
    const before = chrome.readDatabase();
    assert.equal(before.filter(isTarget).length, 70);
    const others = before.filter(row => !isTarget(row));
    assert.ok(others.length > 305);

    await click(page, '#purge-saved');
    await waitForStatus(page, /削除しました/);

    const after = chrome.readDatabase();
    assert.deepEqual(after.filter(isTarget).map(row => row.url), []);
    assert.deepEqual(after, others);
    await until(async () => !(await readNotes(page)).length, '控えも消える');
  });

  scenario('アドレスバーの候補にも残らない', {
    routes: {
      'target.test/': 'http://www.target.test/',
      'www.target.test/': '<title>Zebra</title>',
      'www.target.test/login?code=1': 'http://www.target.test/',
      'other.test/': '<title>Zebra crossing</title>',
    },
  }, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('target.test')]);
    const tab = await chrome.open('about:blank');
    await tab.visit('http://target.test/', 'typed');
    await tab.visit('http://www.target.test/login?code=1');
    await tab.visit('http://other.test/', 'typed');

    /** アドレスバーに text と打ったときの候補に出るサイト */
    const suggest = async text => {
      const omnibox = await chrome.open('chrome://omnibox-internals/');
      await omnibox.run(text => {
        const input = document.querySelector('omnibox-input').shadowRoot.getElementById('input-text');
        input.value = text;
        input.dispatchEvent(new Event('input'));
      }, text);
      const read = () => omnibox.run(() => {
        const texts = [];
        const walk = node => {
          for (const child of [...node.childNodes, ...(node.shadowRoot?.childNodes ?? [])]) {
            if (child.nodeType === Node.TEXT_NODE) texts.push(child.data);
            walk(child);
          }
        };
        walk(document.querySelector('omnibox-output'));
        return texts.join(' ');
      });
      await until(async () => (await read()).includes('search-what-you-typed'), '候補の表示');
      await sleep(700); // 遅れて届く候補を待つ
      const sites = new Set((await read()).match(/https?:\/\/[\w.-]+\.test/g));
      await omnibox.close();
      return [...sites].sort();
    };

    assert.ok((await suggest('zebra')).some(url => url.endsWith('target.test')), '消す前は候補に出る');
    await click(page, '#purge-saved');
    await waitForStatus(page, /削除しました/);
    assert.deepEqual(await suggest('zebra'), ['http://other.test']);
    assert.deepEqual(await suggest('targ'), []);
  });

  scenario('ポップアップで、今見ているサイトだけをその場で消せる', {}, async chrome => {
    const page = await chrome.openOptions({ newWindow: true }); // ウィンドウを取り違えたら気づけるように、2つ開いておく
    await register(chrome, series(9, i => site(`site${i}.test`)));
    await addUrls(page, ['https://www.now.test/a', 'https://sub.now.test/', 'https://other.test/']);
    const url = 'http://taro:secret@www.now.test/article?id=7';
    await chrome.open(url);
    await page.visit(await page.run(() => location.href)); // 前回のタブを復元したときのように、隠れたまま読み込む
    await waitForTexts(page, '#rules .name', series(9, i => `site${i}.test`));
    assert.equal(await page.run(() => document.getElementById('site').value), '', 'タブで開いた画面には、手前のタブのURLを入れない');
    await page.close();
    await chrome.clickIcon(url);
    const popup = await until(() => chrome.findPopup(), 'ポップアップ');
    await waitForTexts(popup, '#scopes .count', ['2件', '3件', '1件', '1件']);

    assert.deepEqual(await readTexts(popup, '#scopes span:not(.count)'),
      ['サイト全体（now.test）', 'サブドメインも含む（〇〇.now.test）', 'このURLから始まるページ', 'このページだけ']);
    assert.deepEqual(await popup.run(() => [document.getElementById('site').value, document.querySelector('#scopes input:checked').value]), ['http://www.now.test/article?id=7', 'host']);
    await click(popup, '#purge-once');
    assert.match(await waitForStatus(popup, /削除しました/), /^2件を削除しました（.*秒）。\nほかの履歴 \d+件はそのままです。$/);
    assert.deepEqual(await listHistory(popup), ['https://other.test/', 'https://sub.now.test/']);

    for (const [scrollY, n] of [[0, 5], [40, 3]]) {
      const [before, ...after] = await popup.run(async (scrollY, n) => {
        scrollTo(0, scrollY);
        document.getElementById('rules').scrollTop = 80;
        const row = document.querySelector(`#rules li:nth-child(${n})`);
        const readTop = () => Math.round(row.getBoundingClientRect().top);
        const toggle = () => new Promise(resolve => {
          row.querySelector('details').addEventListener('toggle', () => resolve(readTop()), { once: true });
          row.querySelector('summary').click();
        });
        return [readTop(), await toggle(), await toggle()];
      }, scrollY, n);
      assert.deepEqual(after, [before, before], `開いても閉じても、${n}行目はマウスの下から動かない`);
    }
  });

  scenario('同意してもらうまでは、履歴もタブのURLも読み取らない', { agreed: false }, async chrome => {
    const url = 'http://www.now.test/';
    await chrome.open(url);
    await chrome.clickIcon(url);
    const popup = await until(() => chrome.findPopup(), 'ポップアップ');
    const isShown = (page, id) => page.run(id => document.getElementById(id).checkVisibility(), id);
    await until(() => isShown(popup, 'agree'), '同意の画面');
    assert.equal(await isShown(popup, 'app'), false);
    assert.equal(await isListening(chrome), false, '開いたページのURLも、Chromeから受け取らない');
    const readScreen = () => popup.run(() => [document.getElementById('saved-count').textContent, document.getElementById('site').value]);
    await register(chrome, [site('now.test')]); // 履歴を読み取れば、件数が出る
    await addUrls(popup, ['http://now.test/2']);
    await popup.run(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(700);
    assert.deepEqual(await readScreen(), ['…', '']);

    await click(popup, '#agree');
    await waitForTexts(popup, '#saved-count', ['2件']);
    assert.deepEqual(await readScreen(), ['2件', url]);
    assert.deepEqual([await isShown(popup, 'agree'), await isShown(popup, 'app')], [false, true]);
    const page = await chrome.openOptions();
    await waitForTexts(page, '#saved-count', ['2件']);
    assert.equal(await isShown(page, 'agree'), false, '2回目からは出ない');
  });

  scenario('画面から登録・解除できる', {}, async chrome => {
    const page = await chrome.openOptions();
    // ChromeのURLの読み方はNode.jsと少し違うので、受け付けない入力はここでも確かめる
    for (const text of ['chrome://settings', 'youtube', 'a.test b.test', 'a.test,b.test', 'a.test/、b.test/', 'https://a.test/ https://b.test/', 'ex*mple.test']) {
      await type(page, text);
      await click(page, '#register');
      assert.match((await readTexts(page, '#site-error'))[0], /http/, text);
    }
    await type(page, 'youtube');
    await page.run(() => { document.getElementById('site').dispatchEvent(new Event('change')); });
    assert.match((await readTexts(page, '#site-error'))[0], /http/, '入力欄を離れるだけでも、理由が分かる');
    await type(page, 'https://example.test/mail/#inbox');
    assert.deepEqual(await readTexts(page, '#scopes span:not(.count)'), ['サイト全体（example.test）', 'サブドメインも含む（〇〇.example.test）',
      'このURLから始まるページ（# 以降は区別しません）', 'このページだけ（# 以降は区別しません）']);
    const readRules = () => page.run(async () => (await chrome.storage.local.get('rules')).rules);
    await type(page, 'example.test');
    await click(page, '#register');
    await waitForTexts(page, '#rules .name', ['example.test']);
    assert.deepEqual(await page.run(() => [document.activeElement.id, document.getElementById('register').disabled]), ['site', true], '続けて次を入力できる');
    await type(page, 'https://www.example.test/');
    await click(page, '#register'); // 同じサイトなので増えない
    await type(page, 'https://blog.test/taro?x=1', 'domain');
    await click(page, '#register');
    await waitForTexts(page, '#rules .name', ['example.test', 'blog.test']);
    assert.deepEqual(await readRules(), [site('example.test'), site('blog.test', 'domain')]);

    await type(page, 'https://example.test/', 'page');
    await click(page, '#register');
    await waitForTexts(page, '#rules .name', ['example.test', 'blog.test', 'example.test']);
    const labels = await page.run(() => [...document.querySelectorAll('#rules button')].map(button => button.ariaLabel));
    assert.deepEqual(labels, ['example.test（サイト全体）', 'blog.test（サブドメインも含む）', 'example.test（このページだけ）']
      .flatMap(name => [`${name}の履歴を削除`, `${name}の登録を解除`]), '読み上げで、どのサイトのどの範囲かを聞き分けられる');
    await click(page, '#rules li:last-child .remove');
    await waitForTexts(page, '#rules .name', ['example.test', 'blog.test']);

    await type(page, 'https://example.test/taro');
    await click(page, '#register');
    await waitForTexts(page, '#rules .name', ['example.test', 'blog.test', 'example.test/taro']);
    await click(page, '#rules li:last-child .remove'); // 同じサイトの、ほかの登録は残る
    await waitForTexts(page, '#rules .name', ['example.test', 'blog.test']);
    await click(page, '#rules .remove');
    await waitForTexts(page, '#rules .name', ['blog.test']);
    assert.deepEqual(await readRules(), [site('blog.test', 'domain')]);
    assert.equal(await page.run(() => document.activeElement.title), 'blog.test', 'キーボードの位置は隣の行へ移る');
  });

  scenario('登録サイトが複数あっても、選んだサイトやページだけを消せる', {}, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('a.test'), site('b.test')]);
    const urls = ['https://a.test/1', 'https://b.test/1', 'https://c.test/', 'https://c.test/#inbox/1', 'https://c.test/#inbox/2',
      'https://c.test/?v=1', 'https://c.test/?v=2', 'https://c.test/x', 'https://c.test/x/1'];
    const tab = await chrome.open('about:blank');
    await addUrls(page, urls);
    await tab.close(); // 画面に戻ると、その間に増えた分も数える
    await waitForTexts(page, '#saved-count', ['2件']);
    await click(page, '#rules summary');
    await waitForTexts(page, '#rules .url', ['https://a.test/1']);
    await chrome.runInWorker(() => {
      const { search } = chrome.history;
      chrome.history.search = query => { globalThis.firstStart ??= query.startTime; return search.call(chrome.history, query); };
    });
    await click(page, '#rules .danger');
    await waitForStatus(page, /^1件を削除しました/);
    assert.ok(await chrome.runInWorker(() => globalThis.firstStart) > 0, '画面が読み込んだ一覧を使い、増えた分だけを読み足す');
    assert.deepEqual(await listHistory(page), urls.slice(1));

    await click(page, '#preview summary');
    await type(page, 'https://c.test/wrong', 'page');
    for (const url of ['https://c.test/x', 'https://c.test/#inbox/1', 'https://c.test/', 'https://c.test/?v=1']) {
      await type(page, ''); // 「このページだけ」は、URLを消して入れ直しても選ばれたままになる
      await type(page, url);
      await waitForTexts(page, '#preview .url', [url]);
      await page.run(() => { document.getElementById('status').textContent = ''; });
      await click(page, '#purge-once');
      await waitForStatus(page, /^1件を削除しました/);
    }
    assert.deepEqual(await listHistory(page), ['https://b.test/1', 'https://c.test/#inbox/2', 'https://c.test/?v=2', 'https://c.test/x/1']);

    await addUrls(page, series(101, i => `https://d.test/${i}`));
    await type(page, 'd.test', 'host');
    await waitForTexts(page, '#preview li:last-child', ['ほか 1件']);
  });

  scenario('「このページだけ」を選んだあとは、URLを直しても、範囲が勝手に広がらない', {}, async chrome => {
    const page = await chrome.openOptions();
    await addUrls(page, [...series(3, i => `https://a.test/${i}`), 'https://b.test/1', 'https://c.test/']);
    await type(page, 'https://a.test/0', 'page');
    await waitForTexts(page, '#scopes .count', ['3件', '3件', '1件', '1件']);
    const purgeOnce = async pattern => {
      await page.run(() => { document.getElementById('status').textContent = ''; });
      await click(page, '#purge-once');
      await waitForStatus(page, pattern);
    };
    const checkTopPage = async (scope, message) => {
      await type(page, 'https://b.test/');
      assert.equal(await readScope(page), scope, message);
    };

    await purgeOnce(/^1件を削除しました/);
    await checkTopPage('host', '消したすぐあとに別のサイトを入れたときだけは、初期値に戻る');
    await type(page, 'https://typo.test/', 'page');
    await checkTopPage('page', '選び直してから、打ち間違いを直したとき');

    await type(page, 'https://a.test/1');
    await purgeOnce(/^1件を削除しました/);
    await type(page, 'https://b.test/typo');
    assert.equal(await readScope(page), 'page', '別のサイトのページを入れたとき');
    await checkTopPage('page', '別のサイトのページを入れてから、直したとき');

    await type(page, 'https://a.test/2');
    await purgeOnce(/^1件を削除しました/);
    await purgeOnce(/^該当する履歴はありませんでした/);
    await checkTopPage('page', '該当する履歴がなくて、直したとき');

    await type(page, '*.c.test');
    await purgeOnce(/^1件を削除しました/);
    await checkTopPage('page', '該当する履歴がなかったあとに、「このページだけ」を選べないものを消したとき');
  });

  scenario('ダブルクリックしても、押したものだけが動く', {}, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('a.test'), site('b.test'), site('c.test')]);
    const urls = ['a', 'b', 'c'].flatMap(name => series(3, i => `https://${name}.test/${i}`));
    await addUrls(page, urls);
    await waitForTexts(page, '#saved-count', ['9件']);

    const readTop = () => page.run(() => document.getElementById('rules').offsetTop);
    const top = await readTop();
    await page.doubleClick('#rules li:nth-child(2) .danger');
    await waitForStatus(page, /^3件を削除しました/);
    assert.deepEqual(await listHistory(page), urls.filter(url => !url.startsWith('https://b.')));
    assert.equal(await readTop(), top, '結果を表示しても、下の行は動かない');

    await page.doubleClick('#rules li:nth-child(1) .remove');
    assert.deepEqual(await readTexts(page, '#rules .name'), ['b.test', 'c.test']);
    assert.equal(await readTop(), top);

    await type(page, 'd.test');
    await page.doubleClick('#register');
    assert.deepEqual(await readTexts(page, '#rules .name'), ['b.test', 'c.test', 'd.test']);
    assert.deepEqual(await page.run(() => chrome.storage.local.get('oneClick')), {}, '下にある設定は変わらない');

    await type(page, `https://e.test/${'very-long-name/'.repeat(20)}`, 'page');
    await click(page, '#register');
    assert.match((await readTexts(page, '#status'))[0], /^e\.test\/very-long.* を登録しました。$/);
    assert.equal(await readTop(), top, '長いURLを登録しても、下の行は動かない');
    await type(page, 'https://f.test/a');
    assert.equal(await readScope(page), 'path', '登録したあとは、初期値に戻る');

    const holdEnter = () => page.run(() => document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true })));
    assert.equal(await holdEnter(), false, 'Enterキーの押しっぱなしも受け付けない');
  });

  scenario('設定をオンにすると、アイコンのクリックだけで消える', {}, async chrome => {
    let page = await chrome.openOptions();
    const url = 'http://blank.test/';
    await chrome.open(url);
    await click(page, '#one-click');
    await until(() => page.run(async () => await chrome.action.getPopup({}) === ''), '設定の反映');
    await page.close();
    await chrome.clickIcon(url);
    page = await until(() => chrome.findPopup(), '登録サイトがないので、登録する画面が開く');

    await register(chrome, [site('target.test')]);
    await addUrls(page, [...series(12, i => `https://target.test/${i}`), 'https://other.test/']);
    await sleep(500);
    await chrome.runInWorker(() => {
      const { deleteUrl } = chrome.history;
      chrome.history.deleteUrl = () => { chrome.history.deleteUrl = deleteUrl; throw new Error('失敗'); };
    });
    await click(page, '#rules .danger');
    await waitForStatus(page, /^履歴を削除できませんでした: 失敗$/); // 1度失敗しても、次の削除はできる
    await chrome.clickIcon(url);
    await sleep(100);
    await chrome.clickIcon(url); // ダブルクリックの2回目で、件数の表示が「0」に変わらない
    await sleep(300);
    await waitForBadge(page, '12');
    assert.deepEqual(await listHistory(page), [url, 'https://other.test/']);
    await waitForBadge(page, ''); // 件数は5秒で消える

    await register(chrome, [site('target.test'), site('kept.test')]);
    await addUrls(page, [...series(300, i => `https://target.test/${i}`), 'https://kept.test/']);
    await click(page, '#rules .danger');
    await waitForStatus(page, /\d+ \/ 300件/);
    await chrome.runInWorker(() => chrome.action.onClicked.addListener(() => { globalThis.isClicked = true; }));
    await chrome.clickIcon(url);
    await until(() => chrome.runInWorker(() => globalThis.isClicked), 'クリックが伝わる');
    await click(page, '#rules li:last-child .remove');
    await waitForBadge(page, '0');
    assert.deepEqual(await listHistory(page), [url, 'https://kept.test/', 'https://other.test/'], '順番を待つ間に登録を解除したサイトは消えない');

    await click(page, '#one-click');
    await until(() => page.run(async () => (await chrome.action.getPopup({})).endsWith('/popup.html')), '設定を戻す');
  });

  scenario('Chromeを起動し直しても、前の日までの履歴をアイコンのクリックだけで消せる', {}, async chrome => {
    await chrome.keepInstalled();
    let page = await chrome.openOptions();
    assert.equal(await page.run(() => chrome.runtime.id), 'ofnkoofdkcdobcbphklamanmpmddobio', '登録サイトは、このIDに結び付けて保存されている');
    await addUrls(page, ['https://old.test/', 'https://future.test/', 'https://other.test/']);
    await register(chrome, [site('old.test'), site('future.test')]);
    await page.run(() => chrome.storage.local.set({ oneClick: true }));
    await chrome.quit();
    chrome.shiftHistory('https://old.test/', -10);
    chrome.shiftHistory('https://future.test/', 10); // 時計のずれた端末から同期されたもの
    await chrome.restart();

    const url = 'http://blank.test/';
    await chrome.open(url);
    page = await chrome.openOptions();
    await until(() => page.run(async () => await chrome.action.getPopup({}) === ''), '設定の反映');
    await page.close();
    await chrome.clickIcon(url);
    page = await chrome.openOptions();
    await waitForBadge(page, '2');
    assert.deepEqual(await listHistory(page), [url, 'https://other.test/']);
  });

  scenario('控えは、履歴から消えたときと、登録を解除したときに消える', {}, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('a.test'), site('b.test')]);
    const waitForNotes = urls => until(async () => (await readNotes(page)).join() === urls.join(), `控え: ${urls}`);
    await addUrls(page, ['https://a.test/1', 'https://a.test/2', 'https://b.test/', 'https://other.test/']);
    await waitForNotes(['https://a.test/1', 'https://a.test/2', 'https://b.test/']);
    await page.run(() => chrome.history.deleteUrl({ url: 'https://a.test/1' }));
    await waitForNotes(['https://a.test/2', 'https://b.test/']);
    await register(chrome, [site('b.test')]);
    await waitForNotes(['https://b.test/']);
    await chrome.stopWorker();
    await addUrls(page, ['https://b.test/2']); // background.js が止まっていても、動き出して控える
    await waitForNotes(['https://b.test/', 'https://b.test/2']);
    await page.run(() => chrome.history.deleteAll());
    await waitForNotes([]);
    await addUrls(page, ['https://b.test/']);
    await waitForNotes(['https://b.test/']);
    await register(chrome, []); // 登録サイトがなくなると、控えも、URLの受け取りもやめる
    await waitForNotes([]);
    // 控えが溜まっても登録できなくならないよう、保存できる量の上限（ふつうは10MB）を外してある
    await page.run(() => chrome.storage.local.set({ test: 'x'.repeat(11e6) }));
  });

  scenario('削除している間に開かれた分も消える', { routes: { 'target.test/out': 'http://other.test/' } }, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('target.test')]);
    const tab = await chrome.open('about:blank', { newWindow: true }); // 隠れた画面は後回しにされ、途中の表示を見逃すことがある
    await tab.visit('http://target.test/out'); // 別のサイトへ転送するので、履歴画面には出ない
    await click(page, '#purge-saved');
    await waitForStatus(page, /^履歴画面に出ない転送用のURLを 1件削除しました。\nほかの履歴 \d+件はそのままです。$/);

    await tab.visit('http://target.test/out');
    await addUrls(page, series(500, i => `https://target.test/${i}`));
    await click(page, '#purge-saved');
    await waitForStatus(page, /\d+ \/ 500件/);
    await page.run(() => { chrome.history.addUrl({ url: 'https://target.test/late' }); });
    await tab.visit('http://target.test/out');
    assert.match((await readTexts(page, '#status'))[0], /削除しています/, 'まだ終わっていない');
    await waitForStatus(page, /^501件を削除しました/);
    assert.deepEqual(chrome.readDatabase().map(row => row.url), ['http://other.test/']);
  });

  scenario('押した直後に画面やChromeを閉じても、最後まで消える', { routes: { 'target.test/': 'http://www.target.test/' } }, async chrome => {
    await chrome.keepInstalled();
    const page = await chrome.openOptions();
    const tab = await chrome.open('about:blank', { newWindow: true });
    await tab.visit('http://target.test/', 'typed'); // 転送元は、履歴画面には出ない
    await register(chrome, [site('target.test')]);
    await addUrls(page, [...series(500, i => `https://target.test/${i}`), ...series(100, i => `https://other.test/${i}`)]);
    await click(page, '#purge-saved');
    assert.match(await waitForStatus(page, /\d{3} \/ 501件/), / [12]\d\d \//, 'まだ半分以上残っている');
    await page.close();
    await chrome.quit();
    const hosts = Object.groupBy(chrome.readDatabase(), row => new URL(row.url).hostname);
    assert.deepEqual(Object.entries(hosts).map(([host, rows]) => [host, rows.length]), [['other.test', 100]]);

    // 閉じる途中で消えたURLの控えは、次に起動したときに消す
    await chrome.restart();
    const reopened = await chrome.openOptions();
    await until(async () => !(await readNotes(reopened)).length, '控えが消える');
  });

  scenario('ほかの画面で始めた削除も、進み具合と結果が分かる', {}, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('target.test')]);
    const other = await chrome.openOptions({ newWindow: true });
    await addUrls(page, series(500, i => `https://target.test/${i}`));
    await waitForTexts(other, '#saved-count', ['500件']);
    await click(page, '#purge-saved');
    await waitForStatus(other, /\d+ \/ 500件/);
    assert.equal(await other.run(() => document.getElementById('purge-saved').disabled), true, '二重に始められない');
    const readBusy = screen => screen.run(() => document.getElementById('status').ariaBusy);
    for (const screen of [page, other]) assert.equal(await readBusy(screen), 'true', '次々に変わる進み具合は、読み上げソフトには読ませない');
    // ほかの画面を隠さないよう、別のウィンドウで開く（隠れた画面は、見えるようになるまで数え直さない）
    const reopened = await chrome.openOptions({ newWindow: true });
    await waitForStatus(reopened, /\d+ \/ 500件/);
    for (const screen of [page, other, reopened]) {
      await waitForStatus(screen, /^500件を削除しました/);
      await waitForTexts(screen, '#saved-count', ['0件']);
      assert.equal(await readBusy(screen), 'false', '結果は読ませる');
    }
    assert.equal(await page.run(() => document.activeElement.id), 'purge-saved', 'キーボードの位置は変わらない');

    await addUrls(page, series(300, i => `https://target.test/${i}`));
    for (const screen of [page, other]) await waitForTexts(screen, '#saved-count', ['300件']);
    await chrome.runInWorker(() => { // 1つめの削除がまだ何も消していないうちに、2つめが押されるようにする
      const { search } = chrome.history;
      chrome.history.search = async query => {
        chrome.history.search = search;
        await new Promise(resolve => setTimeout(resolve, 300));
        return search.call(chrome.history, query);
      };
    });
    await other.run(() => { chrome.action.getBadgeText = async () => ''; }); // ほかの画面の削除に、まだ気づいていない
    for (const screen of [page, other]) await click(screen, '#purge-saved');
    await waitForStatus(page, /^300件を削除しました/);
    await waitForStatus(other, /^該当する履歴はありませんでした/); // ほかの画面で消した分まで、消したと言わない

    // 隠れていた画面に戻ってすぐ、数え直す前に押しても同じ。ほかで消えた分には画面が自分で気づくので、background.js が止まっていても変わらない
    await addUrls(page, ['https://target.test/']);
    await waitForTexts(reopened, '#saved-count', ['1件']);
    await chrome.open('about:blank'); // reopened の手前に開く
    await until(() => reopened.run(() => document.hidden), '画面が隠れる');
    await page.run(() => chrome.history.deleteUrl({ url: 'https://target.test/' }));
    assert.deepEqual(await listHistory(page), []);
    await chrome.stopWorker();
    await click(reopened, '#purge-saved');
    await waitForStatus(reopened, /^該当する履歴はありませんでした/);

    // 画面が履歴を読み込んでいる間に、ほかで消えたときも同じ
    await addUrls(page, ['https://target.test/']);
    await page.run(async () => {
      const { search } = chrome.history;
      const reading = new Promise(resolve => {
        chrome.history.search = async query => {
          chrome.history.search = () => new Promise(() => {}); // 次の読み込みは、まだ終わらない
          const items = await search.call(chrome.history, query);
          await chrome.history.deleteUrl({ url: 'https://target.test/' });
          await new Promise(resolve => setTimeout(resolve, 300)); // 消えたという通知が届く
          setTimeout(resolve);
          return items;
        };
      });
      document.dispatchEvent(new Event('visibilitychange')); // 読み込みを始める
      await reading;
    });
    await waitForTexts(page, '#saved-count', ['1件']);
    await click(page, '#purge-saved');
    await waitForStatus(page, /^該当する履歴はありませんでした/);
  });

  scenario('履歴が増え続けても、読み込みに失敗しても、溜めずに最後の分まで数え直す', {}, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('target.test')]);
    await waitForTexts(page, '#saved-count', ['0件']);
    await page.run(() => { // 履歴がとても多く、読み込みに1秒かかるとき。1回目は失敗する
      const { search } = chrome.history;
      let running = 0;
      let failed = false;
      window.most = 0;
      chrome.history.search = async query => {
        window.most = Math.max(window.most, ++running);
        const items = await search.call(chrome.history, query);
        await new Promise(resolve => setTimeout(resolve, 1000));
        running--;
        if (!failed) { failed = true; throw new Error('失敗'); }
        return items;
      };
    });
    for (const url of series(12, i => `https://target.test/${i}`)) {
      await page.run(url => {
        document.dispatchEvent(new Event('visibilitychange')); // 続けて画面を切り替えても、溜めない
        return chrome.history.addUrl({ url });
      }, url);
      await sleep(200);
    }
    await waitForTexts(page, '#saved-count', ['12件']);
    assert.equal(await page.run(() => window.most), 1);
  });

  scenario('削除が途中で止まったときと、消しきれないときは、そのことを伝える', {}, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('target.test')]);
    await addUrls(page, series(300, i => `https://target.test/${i}`));
    const readHeight = () => page.run(() => document.getElementById('status').offsetHeight);
    const height = await readHeight();
    await click(page, '#purge-saved');
    await waitForStatus(page, /\d+ \/ 300件/);
    await chrome.stopWorker();
    await waitForStatus(page, /^削除の途中で中断されました。もう一度押してください。$/);
    await waitForBadge(page, ''); // 「…」が残ったままにならない
    await until(() => page.run(() => !document.getElementById('purge-saved').disabled), 'もう一度押せるようになる');
    await click(page, '#purge-saved');
    await waitForStatus(page, /そのままです。$/); // この件数を5秒後に消すタイマーが、次の「!」まで消してはいけない

    await addUrls(page, ['https://target.test/new', 'https://target.test/stays']);
    await chrome.runInWorker(() => {
      const { deleteUrl } = chrome.history;
      chrome.history.deleteUrl = details => (details.url.endsWith('/stays') ? Promise.resolve() : deleteUrl.call(chrome.history, details));
    });
    await click(page, '#purge-saved');
    await waitForStatus(page, /1件が残っています。\nそのサイトのタブを閉じて、もう一度押してください。$/);
    assert.equal(await readHeight(), height, '文が変わっても、下の行は動かない');
    assert.deepEqual(await listHistory(page), ['https://target.test/stays']);
    await sleep(5500);
    await waitForBadge(page, '!'); // 件数と違って、時間がたっても消えない
    assert.match(await readTitle(page), /1件が残っています/);
  });

  scenario('履歴の削除が禁止されているChromeでは、理由を表示して何も消さない', {
    preferences: { history: { deleting_enabled: false } },
  }, async chrome => {
    const page = await chrome.openOptions();
    await register(chrome, [site('target.test')]);
    await page.run(async () => { await chrome.history.addUrl({ url: 'https://target.test/' }); await chrome.history.search({ text: '' }); });
    await click(page, '#purge-saved');
    await waitForStatus(page, /履歴の削除が禁止されています/);
    assert.deepEqual(await listHistory(page), ['https://target.test/']);
    await sleep(5500);
    await waitForBadge(page, '!'); // 件数と違って、時間がたっても消えない
    assert.match(await readTitle(page), /禁止されています/);
  });
});
