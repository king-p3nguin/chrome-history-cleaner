// 登録サイト（ルール）の読み取りと、URLがルールに当てはまるかの判定。
// 履歴の削除は、必ずここで「当てはまる」と判定したURLに対してだけ行う。
//
// ルール: { scope, host, port, path, search, hash }
//   scope = host   サイト全体（www. の有無、http / https は区別しない）
//           domain サブドメインも含む
//           path   このURLから始まるページ
//           page   このページだけ

const IP_ADDRESS = /^(?:[\d.]+|\[.*\])$/;
// co.jp や com.au のように、それ自体はサイトではないドメイン
const SECOND_LEVEL = /^(?:ac|ad|co|com|ed|edu|go|gob|gouv|gov|gr|lg|mil|ne|net|nom|or|org)\.[a-z]{2}$/;
// #/inbox や Gmail の #inbox/… のように、# 以降が別ページを表すもの（#見出し は同じページなので対象外）
const HASH_ROUTE = /^#(?:!|[\w-]*\/)/;
// 2つのサイトを続けて入れたもの。Chromeは、空白や「、」のあとも1つ目のURLの続きとして読んでしまう
const TWO_SITES = /^[^/?#]*、|^[^?#]*(?:\s|、[\w-]+\.[a-z]|,https?:\/\/)|[^!-~]https?:\/\//i;

function siteHost(hostname) {
  const host = hostname.replace(/\.$/, '');
  const bare = host.replace(/^www\./, '');
  return bare.includes('.') ? bare : host;
}

const hasDomain = host => host.includes('.') && !IP_ADDRESS.test(host);
const allowsSubdomains = host => hasDomain(host) && !SECOND_LEVEL.test(host);

const trimSlash = path => path.replace(/\/+$/, '');
// %e3 と %E3 は同じ文字。( と %28 のように、文字でも符号でも書かれる記号は、文字にそろえる
const canon = text => text.replace(/%[\da-f]{2}/gi, code => (
  /2[14789AC]|3[AB]|40|7E/i.test(code) ? decodeURIComponent(code) : code.toUpperCase()));
// UTF-8 ではないサイトもあるので、文字には戻さず符号のまま比べる（戻すと、違う言葉が同じになる）
const queryPairs = search => canon(search).slice(1).replaceAll('+', '%20').split('&').filter(Boolean);

/**
 * 入力欄の文字列を読み取る。
 * 成功: { target, scopes: 選べる範囲, scope: 初期値, ignoresHash: # 以降を無視したか } / 失敗: { error }
 */
export function parseInput(text) {
  // https:// と入れたあとにURLを貼り付けると https://https://… になるので、重なりは読み飛ばす
  const [, scheme, wildcard, rest] =
    text.trim().match(/^(?:([a-z][a-z\d+.-]*):\/\/)*(\*\.)?(.*)$/i) ?? [];
  if (scheme && !/^https?$/i.test(scheme)) {
    return { error: 'http:// か https:// のサイトだけ指定できます' };
  }
  const url = rest && !TWO_SITES.test(rest) && URL.parse(`${scheme ?? 'https'}://${rest.replace(/\/\*$/, '/')}`);
  if (
    !url || url.username || url.password ||
    !/^(?:[\w-][\w.-]*|\[.*\])$/.test(url.hostname) || // Chromeは、* や , の入ったものや、. で始まるものも受け付ける
    (!scheme && !url.hostname.includes('.') && !/^(?:localhost|\[.*\])$/.test(url.hostname))
  ) {
    return { error: 'example.com や https://example.com/blog のように、空白を入れずに1つずつ入力してください' };
  }

  const host = siteHost(url.hostname);
  const hash = HASH_ROUTE.test(canon(url.hash)) ? url.hash : '';
  const target = { host, port: url.port, path: url.pathname, search: url.search, hash };
  const isDeep = trimSlash(url.pathname) !== '' || url.search !== '' || hash !== '';

  if (wildcard) {
    if (!allowsSubdomains(host)) return { error: `${host} のサブドメインはまとめて指定できません` };
    if (isDeep) return { error: '*. とページの場所は同時に指定できません' };
  }
  return {
    target,
    scopes: [
      'host',
      ...(allowsSubdomains(host) ? ['domain'] : []),
      ...(isDeep ? ['path'] : []),
      ...(wildcard ? [] : ['page']),
    ],
    scope: wildcard ? 'domain' : isDeep ? 'path' : 'host',
    ignoresHash: url.hash !== hash,
  };
}

export function makeRule(target, scope) {
  const isWholeSite = scope === 'host' || scope === 'domain';
  return {
    scope,
    host: target.host,
    port: target.port,
    path: isWholeSite ? '/' : target.path,
    search: isWholeSite ? '' : target.search,
    hash: isWholeSite ? '' : target.hash,
  };
}

export const ruleKey = r => [r.scope, r.host, r.port, r.path, r.search, r.hash].join(' ');

export const ruleUrl = r => `https://${r.host}${r.port && `:${r.port}`}${r.path}${r.search}${r.hash}`;

/** https://名前:パスワード@example.com/ から「名前:パスワード@」を除く。Chromeの履歴にも、除いた形で記録される */
export const withoutLogin = href => href.replace(/^(https?:\/\/)[^/]*@/, '$1');

/** 画面に出す名前。日本語のURLは読める形に戻す */
export function ruleName(rule) {
  const name = trimSlash(ruleUrl(rule).slice('https://'.length));
  try {
    return decodeURI(name);
  } catch {
    return name;
  }
}

function matchesPage(rule, url) {
  const path = trimSlash(canon(url.pathname));
  const rulePath = trimSlash(canon(rule.path));
  const hash = canon(url.hash);
  const ruleHash = canon(rule.hash);

  if (rule.scope === 'page') {
    return path === rulePath
      && canon(url.search) === canon(rule.search)
      && (ruleHash ? hash === ruleHash : !HASH_ROUTE.test(hash));
  }

  // 「から始まる」は区切り単位で見る。/taro は /taro/1 に当てはまり、/taro2 には当てはまらない
  if (!rule.search && !ruleHash) return path === rulePath || path.startsWith(`${rulePath}/`);
  if (path !== rulePath) return false;
  const pairs = queryPairs(url.search);
  if (!queryPairs(rule.search).every(pair => pairs.includes(pair))) return false;
  const base = trimSlash(ruleHash);
  return !ruleHash || hash === ruleHash || hash === base
    || hash.startsWith(`${base}/`) || hash.startsWith(`${base}?`);
}

function matches(rule, url) {
  if (url.port !== rule.port) return false;
  const host = siteHost(url.hostname);
  if (host !== rule.host) return rule.scope === 'domain' && host.endsWith(`.${rule.host}`);
  return rule.scope === 'host' || rule.scope === 'domain' || matchesPage(rule, url);
}

/** 渡したルールのどれかに当てはまるURLなら true を返す関数を作る */
export function createMatcher(rules) {
  return href => {
    // ホスト名を含まないURLが当てはまることはないので、解析せずに読み飛ばす
    const candidates = rules.filter(rule => href.includes(rule.host));
    if (!candidates.length) return false;
    let url = URL.parse(href);
    // サイトが作ったファイルを開いたページ（blob:https://example.com/…）は、そのサイトの履歴
    if (url?.protocol === 'blob:') url = URL.parse(url.pathname);
    if (url?.protocol !== 'https:' && url?.protocol !== 'http:') return false;
    return candidates.some(rule => matches(rule, url));
  };
}

/**
 * hrefs の転送元になりうるURLの候補（hrefs 自身も含む）。
 * http://example.com/ から https://www.example.com/ へ転送されると、転送元は履歴画面にも
 * history.search にも出ないのに記録には残り、アドレスバーの候補に出続ける。
 */
export function redirectSources(hrefs, rules) {
  const found = new Set();
  for (const href of hrefs) {
    const url = URL.parse(href);
    if (url?.protocol !== 'https:' && url?.protocol !== 'http:') continue;
    const host = siteHost(url.hostname);
    const port = url.port && `:${url.port}`;
    const path = trimSlash(url.pathname);
    const tail = url.search + url.hash;
    const tails = ['/', (path || '/') + tail, `${path}/${tail}`];
    for (const name of hasDomain(host) ? [host, `www.${host}`] : [url.hostname]) {
      for (const scheme of ['http', 'https']) {
        for (const rest of tails) found.add(`${scheme}://${name}${port}${rest}`);
      }
    }
  }
  return [...found].filter(createMatcher(rules));
}
