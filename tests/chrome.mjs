// 実際のChromeを、普段のプロフィールとは別の一時プロフィールで起動して操作する。
// 普段の履歴には触れない。追加のパッケージも要らない。
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const EXTENSION = fileURLToPath(new URL('../extension', import.meta.url));

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** check が真になるまで待つ。パソコンが忙しいと何倍も遅くなるので、上限は長めにとる */
export async function until(check, what, ms = 120000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) {
    // Chromeから答えが返ってこないこともあるので、check を待つ時間も区切る
    const value = await Promise.race([check(), new Promise(resolve => setTimeout(resolve, end - Date.now()).unref())]);
    if (value) return value;
  }
  throw new Error(`時間切れ: ${what}`);
}

/** *.test をすべて受け持つWebサーバー。routes は { 'ホスト/パス': '転送先' | 状態コード | HTML } */
export async function startSites(routes = {}) {
  // 使っていない接続をサーバーから切ると、ちょうどそのとき開いたページに、いつまでも答えが返らないことがある
  const server = http.createServer({ keepAliveTimeout: 0 }, (request, response) => {
    const route = routes[request.headers.host + request.url];
    if (/^https?:/.test(route)) response.writeHead(302, { location: route }).end();
    else response.writeHead(typeof route === 'number' ? route : 200, { 'content-type': 'text/html' })
      .end(typeof route === 'string' ? route : `<title>${request.headers.host}</title>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
}

export async function launch({ port, preferences = {} }) {
  if (!statSync(CHROME, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Chromeが見つかりません: ${CHROME}（環境変数 CHROME_PATH に chrome.exe の場所を指定できます）`);
  }
  const profile = mkdtempSync(path.join(tmpdir(), 'history-test-'));
  mkdirSync(path.join(profile, 'Default'));
  writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify(preferences));
  // アドレスバーの候補を調べる chrome://omnibox-internals を使えるようにする
  writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ internal_only_uis_enabled: true }));
  return start(profile, port);
}

async function start(profile, port, installed) {
  const browser = spawn(CHROME, [
    `--user-data-dir=${profile}`, '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-features=HttpsUpgrades', `--host-resolver-rules=MAP * 127.0.0.1:${port}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const pending = new Map();
  let isRunning = true;
  const exited = new Promise(resolve => browser.once('exit', () => {
    isRunning = false;
    for (const { reject } of pending.values()) reject(new Error('Chromeが終了しました'));
    resolve();
  }));
  let lastId = 0;
  let buffer = Buffer.alloc(0);
  browser.stdio[4].on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let end; (end = buffer.indexOf(0)) >= 0; buffer = buffer.subarray(end + 1)) {
      const { id, result, error } = JSON.parse(buffer.subarray(0, end));
      if (error) pending.get(id)?.reject(new Error(error.message));
      else pending.get(id)?.resolve(result);
      pending.delete(id);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (!isRunning) throw new Error('Chromeが終了しています');
    pending.set(++lastId, { resolve, reject });
    browser.stdio[3].write(`${JSON.stringify({ id: lastId, method, params, sessionId })}\0`);
  });

  async function attach(targetId) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = {
      targetId,
      async run(fn, ...args) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', {
          expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true,
        }, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      },
      async visit(url, transitionType = 'link') {
        await send('Page.navigate', { url, transitionType }, sessionId);
        await until(() => page.run(() => document.readyState === 'complete').catch(() => false), url);
        await sleep(400); // JavaScriptによる転送など、読み込みのあとに続くものを待つ
      },
      /** 本物のマウス操作で、要素の真ん中をダブルクリックする。1回目で並びが変わっても、同じ場所を押し続ける */
      async doubleClick(selector) {
        const { x, y } = await page.run(selector => {
          document.querySelector(selector).scrollIntoView({ block: 'nearest' });
          const box = document.querySelector(selector).getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }, selector);
        for (const clickCount of [1, 2]) {
          for (const type of ['mousePressed', 'mouseReleased']) {
            await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount }, sessionId);
          }
          await sleep(200);
        }
      },
      async close() {
        await send('Target.closeTarget', { targetId });
        await until(async () => !(await targets('page')).some(target => target.targetId === targetId), 'タブを閉じる');
      },
      detach: () => send('Target.detachFromTarget', { sessionId }),
    };
    return page;
  }
  async function open(url, { newWindow = false } = {}) {
    const page = await attach((await send('Target.createTarget', { url, newWindow })).targetId);
    await until(() => page.run(want => document.readyState === 'complete' && (location.href !== 'about:blank' || want === 'about:blank'), url).catch(() => false), url);
    return page;
  }

  async function quit() {
    send('Browser.close').catch(() => {});
    await exited;
  }
  async function dispose() {
    await quit();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  const { id } = installed ?? await send('Extensions.loadUnpacked', { path: EXTENSION })
    .catch(async error => { await dispose(); throw error; });
  const popupUrl = `chrome-extension://${id}/popup.html`;
  const targets = async type => (await send('Target.getTargets', { filter: [{ type }] })).targetInfos;

  const findWorker = async () => (await targets('service_worker')).find(({ url }) => url === `chrome-extension://${id}/background.js`);
  /** background.js の中で fn を実行する。つないだままだと動き続けてしまうので、すぐに離れる */
  async function runInWorker(fn, ...args) {
    const worker = await attach((await findWorker()).targetId);
    return worker.run(fn, ...args).finally(worker.detach);
  }
  const waitForWorker = () => until(() => runInWorker(() => chrome.storage.onChanged.hasListeners()).catch(() => false), '拡張機能の起動');
  // 動き出す前に開いたURLは控えられないので、待っておく
  await waitForWorker().catch(async error => { await dispose(); throw error; });

  return {
    open, quit, dispose, runInWorker,
    /** background.js を止める */
    async stopWorker() {
      const { targetId } = await findWorker();
      await send('Target.closeTarget', { targetId });
      await until(async () => (await findWorker())?.targetId !== targetId, 'background.js の停止');
    },
    /** ここで入れた拡張機能は、Chromeを終了すると外れる。「再読み込み」をすると、普段の使い方と同じように残る */
    async keepInstalled() {
      const { targetId } = await findWorker();
      const page = await open('chrome://extensions');
      await page.run(async id => {
        await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
        await chrome.developerPrivate.reload(id);
      }, id);
      await until(async () => (await findWorker())?.targetId !== targetId, '再読み込み');
      await waitForWorker();
      await page.close();
    },
    /** 終了したChromeを、同じプロフィールで起動し直す。先に keepInstalled を呼んでおく */
    async restart() {
      const starting = start(profile, port, { id });
      this.dispose = async () => (await starting).dispose(); // 起動の途中で時間切れになっても片付ける
      Object.assign(this, await starting);
    },
    openOptions: options => open(popupUrl, options),
    /** url を開いているウィンドウで、ツールバーのアイコンをクリックする */
    async clickIcon(url) {
      const tab = (await targets('tab')).find(target => target.url === url);
      await send('Extensions.triggerAction', { id, targetId: tab.targetId });
    },
    async findPopup() {
      const target = (await targets('page')).find(({ url }) => url === popupUrl);
      const page = target && await attach(target.targetId);
      // 開いた直後は、まだ空のページのことがある
      return await page?.run(() => document.readyState === 'complete' && Boolean(chrome.storage)).catch(() => false) && page;
    },
    /** 履歴データベースの中身。Chromeが動いている間は写しを取って読む */
    readDatabase() {
      const copy = path.join(profile, 'copy.db');
      copyFileSync(path.join(profile, 'Default', 'History'), copy);
      const db = new DatabaseSync(copy, { readOnly: true });
      const select = sql => {
        const statement = db.prepare(sql);
        statement.setReadBigInts(true); // 訪問時刻はマイクロ秒なので、ふつうの数値に収まらない
        return statement.all();
      };
      try {
        // from_visit（直前のページへの参照）だけは、直前のページを消すとChromeがつなぎ直す
        const visits = Map.groupBy(select('SELECT * FROM visits ORDER BY id').map(({ from_visit, ...visit }) => visit), visit => visit.url);
        return select("SELECT * FROM urls WHERE url LIKE 'http%' ORDER BY id").map(row => ({ ...row, visits: visits.get(row.id) }));
      } finally {
        db.close();
      }
    },
    /** 終了したChromeの履歴で、url を開いた日を days 日ずらす */
    shiftHistory(url, days) {
      const db = new DatabaseSync(path.join(profile, 'Default', 'History'));
      const shift = `+ ${days * 86400e6}`;
      db.prepare(`UPDATE visits SET visit_time = visit_time ${shift} WHERE url = (SELECT id FROM urls WHERE url = ?)`).run(url);
      db.prepare(`UPDATE urls SET last_visit_time = last_visit_time ${shift} WHERE url = ?`).run(url);
      db.close();
    },
  };
}
