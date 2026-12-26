import { describeResult, formatCount, readHistory } from './history.js';
import { createMatcher, makeRule, parseInput, ruleKey, ruleName, withoutLogin } from './rules.js';

const SCOPE_NAMES = {
  host: 'サイト全体',
  domain: 'サブドメインも含む',
  path: 'このURLから始まるページ',
  page: 'このページだけ',
};
const LIST_LIMIT = 100;
const INTERRUPTED = '削除の途中で中断されました。もう一度押してください。';

const $ = id => document.getElementById(id);

let rules = [];
let pages; // 履歴の全ページ。読み込みが終わるまでは undefined
let readAt; // pages を読み込み始めた時刻
let removedAt = 0; // 最後に履歴が消えた時刻
let draft; // 入力欄を読み取った結果
let wantsPage = false; // 「このページだけ」を選んだか
let doneHost; // 「このページだけ」で履歴を消したばかりのサイト
let isBusy = false;

function element(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function findPages(targets) {
  const isTarget = createMatcher(targets);
  return pages?.filter(page => isTarget(page.url));
}

function countText(targets) {
  const found = findPages(targets);
  return found ? formatCount(found.length) : '…';
}

function fillPages(list, targets) {
  const found = findPages(targets) ?? [];
  list.replaceChildren(...found.slice(0, LIST_LIMIT).map(({ title, url }) => element('li', { title: url },
    ...(title ? [element('span', { textContent: title })] : []),
    element('span', { className: 'url', textContent: url }),
  )));
  if (found.length > LIST_LIMIT) {
    list.append(element('li', { textContent: `ほか ${formatCount(found.length - LIST_LIMIT)}` }));
  }
}

/** 結果などの文を出す。次々に変わる進み具合（isProgress）は、読み上げソフトには読ませない */
function showStatus(content, isProgress = false) {
  $('status').ariaBusy = isProgress;
  $('status').replaceChildren(content);
}

async function refresh() {
  const startedAt = Date.now();
  pages = await readHistory();
  readAt = startedAt;
  render();
}

/** 数え直す。別の画面やアイコンのクリックで始めた削除が続いていれば、進み具合と結果も表示する */
async function recount() {
  const badge = await chrome.action.getBadgeText({});
  if (badge === '…' && !isBusy) purge();
  await refresh();
}

let timer;
let reading;
/** 履歴が変わったので数え直す。続けて変わることが多いので、少し待ってからまとめて読む */
function recountSoon(ms = 300) {
  if (document.hidden || isBusy) return;
  timer ??= setTimeout(async () => {
    await reading; // 履歴が多いと時間がかかる。終わらないうちに次を始めると、溜まっていく
    timer = undefined;
    reading = recount().catch(console.error);
  }, ms);
}

// ---- 登録サイト ----

const saveRules = next => chrome.storage.local.set({ rules: next });

/** 登録や解除を伝える。長いURLは1行に縮めて、下の行を動かさない */
const announce = (rule, text) => showStatus(element('span', {},
  element('span', { className: 'site-name', textContent: ruleName(rule) }), text));

// 登録サイトごとの行。作り直すと、開いた一覧が閉じ、キーボードの位置も失われるので使い回す
const rows = new Map();

function createRow(rule) {
  const name = ruleName(rule);
  const fullName = `${name}（${SCOPE_NAMES[rule.scope]}）`; // 同じサイトを違う範囲で登録しても、読み上げで聞き分けられるように
  const note = element('span', { className: 'note' });
  const list = element('ol', { className: 'pages' });
  let top;
  const details = element('details', {
    onclick() { top = node.getBoundingClientRect().top; },
    ontoggle() {
      update();
      // 開閉すると一覧の高さが変わる。押した行がマウスの下から動かないように、
      // まず画面全体を、足りなければ一覧の中をスクロールする
      details.scrollIntoView({ block: 'nearest' });
      scrollBy(0, node.getBoundingClientRect().top - top);
      $('rules').scrollTop += node.getBoundingClientRect().top - top;
      details.scrollIntoView({ block: 'nearest' }); // 背の低い画面では、開いた一覧が見えることを優先する
    },
  }, element('summary', { title: name }, element('span', { className: 'name', textContent: name }), note), list);
  const purgeButton = element('button', {
    type: 'button', className: 'danger', textContent: '履歴を削除', ariaLabel: `${fullName}の履歴を削除`,
    onclick: () => purge([rule]),
  });
  const removeButton = element('button', {
    type: 'button', className: 'remove', textContent: '×', title: '登録を解除', ariaLabel: `${fullName}の登録を解除`,
    onclick() {
      const neighbor = node.nextElementSibling ?? node.previousElementSibling;
      (neighbor?.querySelector('summary') ?? $('site')).focus(); // この行は消えるので、キーボードの位置を移しておく
      saveRules(rules.filter(other => ruleKey(other) !== ruleKey(rule)));
      announce(rule, ' の登録を解除しました。');
    },
  });
  const node = element('li', {}, details, element('div', { className: 'row-buttons' }, purgeButton, removeButton));

  function update() {
    note.textContent = `${SCOPE_NAMES[rule.scope]}・${countText([rule])}`;
    purgeButton.disabled = isBusy;
    if (details.open) fillPages(list, [rule]);
  }
  return { node, update };
}

function renderRows() {
  const keys = rules.map(ruleKey);
  for (const [key, row] of rows) {
    if (!keys.includes(key)) {
      row.node.remove();
      rows.delete(key);
    }
  }
  for (const [i, key] of keys.entries()) {
    if (!rows.has(key)) {
      rows.set(key, createRow(rules[i]));
      $('rules').append(rows.get(key).node);
    }
    rows.get(key).update();
  }
}

// ---- サイトを指定 ----

const draftRule = () => makeRule(draft.target, draft.scope);

function scopeLabel(scope) {
  const site = ruleName(makeRule(draft.target, 'host'));
  if (scope === 'host') return `${SCOPE_NAMES.host}（${site}）`;
  if (scope === 'domain') return `${SCOPE_NAMES.domain}（〇〇.${site}）`;
  return SCOPE_NAMES[scope] + (draft.ignoresHash ? '（# 以降は区別しません）' : '');
}

/**
 * 入力欄を読み取る。「このページだけ」を選んだあとは、URLを直しても、消す範囲を広げない。
 * 消したすぐあとに別のサイトのトップページを入れたときだけは、次の作業とみて初期値に戻す。
 */
function readDraft(scope) {
  const parsed = parseInput($('site').value);
  draft = parsed.error ? undefined : parsed;
  const isOtherSite = draft && draft.target.host !== doneHost;
  if (isOtherSite && draft.scopes.includes('path')) doneHost = undefined; // 次のページを選び始めている
  if (wantsPage && !(doneHost && isOtherSite)) scope = 'page';
  if (draft?.scopes.includes(scope)) draft.scope = scope;
  $('site-error').textContent = '';
  $('scopes').replaceChildren(...(draft?.scopes ?? []).map(value => element('label', {},
    element('input', {
      type: 'radio', name: 'scope', value, checked: value === draft.scope,
      onchange() {
        draft.scope = value;
        wantsPage = value === 'page';
        doneHost = undefined;
        renderDraft();
      },
    }),
    element('span', { textContent: scopeLabel(value) }),
    element('span', { className: 'count' }),
  )));
  renderDraft();
}

function renderDraft() {
  $('choice').hidden = !draft;
  const isSaved = draft && rules.some(rule => ruleKey(rule) === ruleKey(draftRule()));
  $('register').disabled = isSaved || !$('site').value;
  $('register').textContent = isSaved ? '登録済み' : '登録する';
  $('purge-once').disabled = isBusy || !draft;
  if (!draft) return;
  for (const [i, label] of [...$('scopes').children].entries()) {
    label.querySelector('.count').textContent = countText([makeRule(draft.target, draft.scopes[i])]);
  }
  if ($('preview').open) fillPages($('preview').querySelector('ol'), [draftRule()]);
}

const showInputError = () => { $('site-error').textContent = parseInput($('site').value).error; };

function render() {
  $('saved-count').textContent = rules.length ? countText(rules) : '';
  $('purge-saved').disabled = isBusy || !rules.length;
  $('empty').hidden = rules.length > 0;
  renderRows();
  renderDraft();
}

// ---- 削除 ----

/** 履歴を消し、終わるまでボタンを止める。targets を省くと、もう始まっている削除が終わるのを待つ */
function purge(targets = []) {
  const isTarget = createMatcher(targets);
  const known = findPages(targets)?.map(page => page.url);
  const pressed = document.activeElement;

  function finish(message) {
    isBusy = false;
    showStatus(message);
    render();
    // 削除中はボタンを無効にするので、キーボードの位置が失われている
    if (document.activeElement === document.body) pressed.focus();
    recountSoon();
  }

  isBusy = true;
  showStatus('削除しています…');
  render();

  const port = chrome.runtime.connect();
  port.onMessage.addListener(({ done, total, result, error }) => {
    if (done) {
      showStatus(`削除しています… ${done.toLocaleString('ja-JP')} / ${formatCount(total)}\n画面を閉じても、最後まで続きます。`, true);
      return;
    }
    port.disconnect();
    if (result) pages = pages?.filter(page => !isTarget(page.url));
    finish(error ?? (result ? describeResult(result) : INTERRUPTED));
  });
  port.onDisconnect.addListener(() => finish(INTERRUPTED));
  // pages を読み込み始めたあとに履歴が消えていたら、もう無いページまで数えてしまうので渡さない
  port.postMessage({ rules: targets, ...(readAt > removedAt && { known, since: readAt }) });
}

// ---- 操作 ----

// ダブルクリックの2回目と、Enterキーの押しっぱなしは受け付けない。
// 1回目で並びが変わると、隣のサイトのボタンなど、別のものを押したことになってしまう
addEventListener('click', event => {
  if (event.detail > 1) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);
addEventListener('keydown', event => {
  if (event.repeat && event.key === 'Enter') event.preventDefault();
}, true);

$('purge-saved').onclick = () => purge(rules);
$('purge-once').onclick = () => {
  const rule = draftRule();
  if (rule.scope === 'page') doneHost = findPages([rule])?.length ? rule.host : undefined;
  purge([rule]);
};
$('site').oninput = () => readDraft();
// 「今すぐ履歴を削除」が押せない理由が分かるように、入力を終えた時点で伝える
$('site').onchange = () => { if (!draft && $('site').value) showInputError(); };
$('preview').ontoggle = renderDraft;

$('picker').onsubmit = event => {
  event.preventDefault();
  if (!draft) return showInputError();
  const rule = draftRule();
  saveRules([...rules, rule]);
  announce(rule, ' を登録しました。');
  $('site').value = '';
  $('site').focus();
  wantsPage = false;
  readDraft();
};

$('one-click').onchange = event => {
  const oneClick = event.target.checked;
  chrome.storage.local.set({ oneClick });
  showStatus(oneClick
    ? 'オンにしました。次からは、アイコンをクリックするとすぐに登録サイトの履歴を削除します。'
    : 'オフにしました。次からは、アイコンをクリックするとこの画面が開きます。');
};

chrome.storage.onChanged.addListener(changes => {
  if (changes.oneClick) $('one-click').checked = changes.oneClick.newValue;
  if (changes.rules) {
    rules = changes.rules.newValue;
    render();
  }
});

// ---- 起動 ----

/** 最初に使うときに、何を読み取り、何を保存するかを伝えて、同意をもらう */
async function askConsent() {
  $('app').hidden = true;
  $('consent').hidden = false;
  await new Promise(resolve => { $('agree').onclick = resolve; });
  chrome.storage.local.set({ agreed: true });
  $('consent').hidden = true;
  $('app').hidden = false;
}

const saved = await chrome.storage.local.get({ rules: [], oneClick: false, agreed: false });
rules = saved.rules;
$('one-click').checked = saved.oneClick;
if (!saved.agreed) await askConsent(); // 履歴とタブのURLを読み取るのは、ここから先だけにする

// 別の画面やアイコンのクリックで、開いたり消したりした分も数え直す
chrome.history.onVisited.addListener(() => recountSoon());
chrome.history.onVisitRemoved.addListener(() => {
  removedAt = Date.now();
  recountSoon();
});
document.onvisibilitychange = () => recountSoon(0); // 戻ってきたときは、待たずに数え直す

const [[tab], ownTab] = await Promise.all([
  chrome.tabs.query({ active: true, currentWindow: true }),
  chrome.tabs.getCurrent(),
]);
// この画面をタブで開いているとき（ownTab）は、手前にある別のタブのURLを入れない
if (!ownTab && /^https?:/.test(tab?.url)) {
  $('site').value = withoutLogin(tab.url);
  readDraft('host');
}
render();
reading = recount().catch(console.error);
