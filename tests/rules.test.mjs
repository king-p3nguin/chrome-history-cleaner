import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatcher, makeRule, parseInput, redirectSources, ruleKey, ruleName } from '../extension/rules.js';

const rule = (input, scope) => {
  const parsed = parseInput(input);
  assert.ok(!parsed.error, `${input}: ${parsed.error}`);
  return makeRule(parsed.target, scope ?? parsed.scope);
};

function check(name, input, scope, { hit, miss }) {
  test(name, () => {
    const isTarget = createMatcher([rule(input, scope)]);
    for (const url of hit) assert.equal(isTarget(url), true, `消えるべき: ${url}`);
    for (const url of miss) assert.equal(isTarget(url), false, `残るべき: ${url}`);
  });
}

check('サイト全体は www と http / https を区別しない', 'https://www.example.com/', 'host', {
  hit: [
    'https://example.com/', 'http://example.com/', 'https://www.example.com/a/b?c=d#e', 'http://www.example.com/',
    'https://example.com./', 'blob:https://example.com/0b1c-22',
  ],
  miss: [
    'https://mail.example.com/', 'https://notexample.com/', 'https://example.com.evil.test/', 'https://example.co/',
    'https://example.com:8443/', 'https://my-example.com/', 'https://www.www.example.com/',
    'https://www.google.com/search?q=example.com', 'https://other.test/https://example.com/',
    'https://other.test/#https://example.com/', 'https://example.com@other.test/',
    'blob:https://other.test/example.com', 'ftp://example.com/', 'file:///C:/example.com/index.html',
    'chrome-extension://abc/example.com', 'data:text/html,https://example.com/', '', 'example.com',
  ],
});

check('サブドメインも含む', 'example.com', 'domain', {
  hit: ['https://example.com/', 'https://www.example.com/', 'https://a.b.example.com/x', 'https://www.shop.example.com/'],
  miss: ['https://notexample.com/', 'https://example.com.evil.test/', 'https://example.org/', 'https://sub.example.com:8080/'],
});

check('サブドメインを指定したら親や兄弟は消さない', 'https://mail.google.com/', 'host', {
  hit: ['https://mail.google.com/mail/u/0/#inbox'],
  miss: ['https://www.google.com/', 'https://google.com/', 'https://docs.google.com/', 'https://x.mail.google.com/'],
});

check('このURLから始まるページは / 区切りで判定する', 'https://x.com/taro', 'path', {
  hit: ['https://x.com/taro', 'https://x.com/taro/', 'https://x.com/taro/status/1', 'https://www.x.com/taro?s=20', 'https://x.com/taro#top'],
  miss: ['https://x.com/taro2', 'https://x.com/', 'https://x.com/jiro', 'https://x.com/Taro', 'https://x.com/a/taro', 'https://x.com/search?q=/taro'],
});

check('クエリ付きは、指定した値がそろっているページだけ', 'https://www.youtube.com/watch?v=abc', 'path', {
  hit: ['https://www.youtube.com/watch?v=abc', 'https://www.youtube.com/watch?v=abc&t=10s', 'https://youtube.com/watch?t=10s&v=abc'],
  miss: ['https://www.youtube.com/watch?v=abcd', 'https://www.youtube.com/watch', 'https://www.youtube.com/watch/x?v=abc', 'https://www.youtube.com/embed?v=abc', 'https://www.youtube.com/watch?w=abc'],
});

check('クエリの値が2つあれば、両方がそろっているページだけ', 'https://shop.test/item?lang=ja&id=5', undefined, {
  hit: ['https://shop.test/item?id=5&lang=ja'], miss: ['https://shop.test/item?lang=ja&id=6', 'https://shop.test/item?lang=en&id=5'],
});

check('トップのクエリ付きURLでサイト全体を消さない', 'https://blog.test/?p=123', undefined, {
  hit: ['https://blog.test/?p=123', 'https://blog.test/?p=123&preview=1'],
  miss: ['https://blog.test/', 'https://blog.test/?p=1234', 'https://blog.test/about?p=123'],
});

check('このページだけ', 'https://example.com/blog', 'page', {
  hit: ['https://example.com/blog', 'https://example.com/blog/', 'http://www.example.com/blog#comments'],
  miss: ['https://example.com/blog/1', 'https://example.com/blog?page=2', 'https://example.com/', 'https://example.com/blog#/draft'],
});

check('このページだけ（トップページ）', 'https://example.com/', 'page', {
  hit: ['https://example.com/', 'http://www.example.com/#top'],
  miss: ['https://example.com/blog', 'https://example.com/?a=1', 'https://example.com/#/draft', 'https://sub.example.com/'],
});

check('このページだけ（?つき）', 'https://example.com/?v=1', 'page', {
  hit: ['https://example.com/?v=1', 'https://example.com/?v=1#top'],
  miss: ['https://example.com/?v=2', 'https://example.com/?v=1&t=9', 'https://example.com/', 'https://example.com/?v=1#/draft'],
});

check('このページだけ（# 以降がページを表すとき）', 'https://app.test/#/inbox', 'page', {
  hit: ['https://app.test/#/inbox'], miss: ['https://app.test/#/inbox/42', 'https://app.test/#/sent', 'https://app.test/'],
});

check('# 以降がページを表すURLは、そのページだけ', 'https://app.test/#/inbox', undefined, {
  hit: ['https://app.test/#/inbox', 'https://app.test/#/inbox/42', 'https://app.test/#/inbox?x=1'],
  miss: ['https://app.test/', 'https://app.test/#/inbox2', 'https://app.test/#/settings', 'https://app.test/other#/inbox'],
});

check('#! で始まるURLも、そのページだけ', 'https://app.test/#!/taro', undefined, {
  hit: ['https://app.test/#!/taro', 'https://app.test/#!/taro/1'], miss: ['https://app.test/', 'https://app.test/#!/jiro'],
});

check('Gmailのように # の後が / で始まらないURLも、そのページだけ', 'https://mail.google.com/mail/u/0/#inbox/abc', undefined, {
  hit: ['https://mail.google.com/mail/u/0/#inbox/abc'],
  miss: ['https://mail.google.com/mail/u/0/#inbox/xyz', 'https://mail.google.com/mail/u/0/#inbox', 'https://mail.google.com/mail/u/0/'],
});

check('文字コードがUTF-8ではないサイトの検索も、言葉ごとに見分ける', 'https://shop.test/search?q=%C5%EC%B5%FE', undefined, {
  hit: ['https://shop.test/search?q=%c5%ec%b5%fe&page=2'], miss: ['https://shop.test/search?q=%C2%E7%BA%E5'],
});

check('検索の言葉の空白は + でも %20 でも同じ', 'https://shop.test/search?q=a+b', undefined, {
  hit: ['https://shop.test/search?q=a%20b'], miss: ['https://shop.test/search?q=ab', 'https://shop.test/search?q=a%2Bb'],
});

check('日本語のURLは表記が違っても同じページ', 'https://ja.wikipedia.org/wiki/日本', 'path', {
  hit: ['https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC', 'https://ja.wikipedia.org/wiki/%e6%97%a5%e6%9c%ac'],
  miss: ['https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC%E8%AA%9E', 'https://ja.wikipedia.org/wiki/'],
});

check('このページだけでも、表記の違いは区別しない', 'https://ja.wikipedia.org/wiki/日本?a=あ', 'page', {
  hit: ['https://ja.wikipedia.org/wiki/%e6%97%a5%e6%9c%ac?a=%e3%81%82'], miss: ['https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC?a=%E3%81%84'],
});

check('かっこなどの記号は、文字のままでも % の符号でも同じページ', 'https://example.com/wiki/A_(B)?q=site:c.com', undefined, {
  hit: ['https://example.com/wiki/A_%28B%29?q=site%3Ac.com', 'https://example.com/wiki/A_(B)?q=site%3ac.com&page=2'],
  miss: ['https://example.com/wiki/A_%28C%29?q=site:c.com', 'https://example.com/wiki/A_(B)?q=site%26c.com'],
});

check('符号で書かれた / や & は、区切りの / や & とは別の文字', 'https://example.com/a?q=b', undefined, {
  hit: ['https://example.com/a?q=b&r=c'], miss: ['https://example.com/a%2Fb?q=b', 'https://example.com/a?q=b%26r=c'],
});

test('どの範囲を選んでも、入れたURL自身は対象になる', () => {
  for (const url of ['https://example.com/', 'https://www.example.com/a/b/?c=d&e=#top', 'http://localhost:3000/#/x', 'https://app.test/#%21/x',
    'https://example.com//', 'https://example.com/%E6%97%A5%28%29?q=%C5%EC+a%2Bb', 'https://mail.google.com/mail/u/0/#inbox/abc', 'http://[::1]:8080/a']) {
    for (const scope of parseInput(url).scopes) assert.ok(createMatcher([rule(url, scope)])(url), `${url}: ${scope}`);
  }
});

check('日本語ドメイン', '日本語.jp', 'host', { hit: ['https://xn--wgv71a119e.jp/'], miss: ['https://example.jp/'] });

check('ポート番号は別のサイト', 'http://localhost:3000/', 'host', {
  hit: ['http://localhost:3000/', 'http://localhost:3000/a'],
  miss: ['http://localhost/', 'http://localhost:5173/', 'http://localhost:30001/', 'http://app.localhost:3000/'],
});

check('IPアドレス', '192.168.0.1', 'host', {
  hit: ['http://192.168.0.1/login'], miss: ['http://192.168.0.10/', 'http://192.168.0.1:8080/', 'http://1.192.168.0.1.test/'],
});

test('入力に応じた範囲の初期値と選択肢', () => {
  const pick = input => { const { scope, scopes } = parseInput(input); return [scope, scopes.join()]; };
  assert.deepEqual(pick('example.com'), ['host', 'host,domain,page']);
  assert.deepEqual(pick('  https://www.example.com/  '), ['host', 'host,domain,page']);
  assert.deepEqual(pick('https://example.com/#top'), ['host', 'host,domain,page']);
  assert.deepEqual(pick('example.com/*'), ['host', 'host,domain,page']);
  assert.deepEqual(pick('https://https://example.com/'), ['host', 'host,domain,page']);
  assert.deepEqual(pick('https://example.com//'), ['host', 'host,domain,page']);
  assert.deepEqual(pick('*.example.com'), ['domain', 'host,domain']);
  assert.deepEqual(pick('https://*.example.com/*'), ['domain', 'host,domain']);
  assert.deepEqual(pick('example.com/blog'), ['path', 'host,domain,path,page']);
  assert.deepEqual(pick('localhost:3000'), ['host', 'host,page']);
  assert.deepEqual(pick('http://intranet/'), ['host', 'host,page']);
  assert.deepEqual(pick('192.168.0.1'), ['host', 'host,page']);
  assert.deepEqual(pick('[::1]:8080'), ['host', 'host,page']);
  assert.deepEqual(pick('ｅｘａｍｐｌｅ．ｃｏｍ'), ['host', 'host,domain,page']);
});

test('無関係なサイトを巻き込む指定はできない', () => {
  for (const input of ['co.jp', 'www.co.jp', 'com.au', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'ed.jp', 'lg.jp', 'gr.jp', 'ad.jp', 'org.uk', 'gov.uk']) {
    assert.deepEqual(parseInput(input).scopes, ['host', 'page'], input);
  }
  for (const input of ['*.co.jp', '*.ac.jp', '*.com', '*', '*.', '*.*', '*.example.com/blog', 'ex*mple.com', '.example.com', 'https://。', 'com', 'youtube']) {
    assert.ok(parseInput(input).error, input);
  }
});

test('サイトのURLでない入力は受け付けない', () => {
  for (const input of ['', '   ', 'https://', 'chrome://settings', 'file:///C:/a.html', 'about:blank', 'javascript:alert(1)',
    'taro@example.com', 'mailto:taro@example.com', 'foo bar.com', 'ニコニコ動画']) {
    assert.ok(parseInput(input).error, JSON.stringify(input));
  }
});

test('2つのサイトを続けて入れたものは受け付けない', () => {
  for (const input of ['a.com\nb.com', 'a.com,b.com', 'a.com、b.com', 'a.com/ b.com/', 'a.com/x　b.com/y', 'a.com/、b.com/', '例え.jp、テスト.jp', 'https://a.com/ https://b.com/',
    'https://a.com/、https://b.com/', 'https://a.com/,https://b.com/', 'https://a.com/?x=1 https://b.com/', 'https://a.com/?x=1、https://b.com/', 'https://a.com/，https://b.com/', 'https://a.com・https://b.com', 'https://a.com/x ページの題名']) {
    assert.ok(parseInput(input).error, JSON.stringify(input));
  }
  for (const input of ['https://ja.wikipedia.org/wiki/今日、恋をはじめます', 'https://example.com/search?q=東京 天気', 'https://example.com/0,1518,99,00.html',
    'https://web.archive.org/web/2020/https://a.com/', 'https://example.com/?u=https://a.com,https://b.com']) {
    assert.ok(!parseInput(input).error, `1つのURL: ${input}`);
  }
});

test('同じ指定は同じキーになる', () => {
  assert.equal(ruleKey(rule('http://www.example.com')), ruleKey(rule('https://example.com/')));
  assert.equal(ruleKey(rule('https://example.com/a', 'host')), ruleKey(rule('example.com')));
});

test('違う指定は、同じサイトの中でも違うキーになる', () => {
  const inputs = ['example.com', '*.example.com', 'example.com:8080', 'example.com/a', 'example.com/b', 'example.com/a?v=1', 'example.com/a?v=2',
    'example.com/a#/x', 'example.com/a#/y'];
  const keys = [...inputs.map(input => ruleKey(rule(input))), ruleKey(rule('example.com/a', 'page'))];
  assert.equal(new Set(keys).size, keys.length);
});

test('表示名', () => {
  assert.equal(ruleName(rule('https://www.example.com/')), 'example.com');
  assert.equal(ruleName(rule('http://localhost:3000/')), 'localhost:3000');
  assert.equal(ruleName(rule('https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC')), 'ja.wikipedia.org/wiki/日本');
  assert.equal(ruleName(rule('https://example.com/%E0%A4%A')), 'example.com/%E0%A4%A');
});

test('ルールが空なら何にも当てはまらない', () => {
  assert.equal(createMatcher([])('https://example.com/'), false);
});

test('ルールが複数あれば、どれかに当てはまるURLが対象になる', () => {
  const isTarget = createMatcher([rule('https://example.com/a'), rule('https://example.com/b'), rule('other.test')]);
  assert.deepEqual(['https://example.com/a', 'https://example.com/b', 'https://example.com/c', 'https://other.test/a'].map(isTarget), [true, true, false, true]);
});

test('転送元の候補は、同じルールに当てはまるURLだけ', () => {
  const rules = [rule('https://www.example.com/', 'host')];
  const sources = redirectSources(['https://www.example.com/blog/?a=1'], rules);
  for (const url of ['http://example.com/', 'https://example.com/', 'http://www.example.com/', 'http://example.com/blog/?a=1', 'https://www.example.com/blog?a=1']) {
    assert.ok(sources.includes(url), url);
  }
  assert.ok(redirectSources(['https://example.com/a'], rules).includes('https://example.com/a/'));
  assert.ok(redirectSources(['http://localhost:3000/a/'], [rule('localhost:3000')]).includes('http://localhost:3000/a'));
  assert.ok(sources.every(createMatcher(rules)));

  const page = [rule('https://example.com/blog', 'path')];
  assert.ok(redirectSources(['https://example.com/blog'], page).every(url => new URL(url).pathname.startsWith('/blog')));
  assert.deepEqual(redirectSources([], page), []);
});
