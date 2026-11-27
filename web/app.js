// Read-only browser UI for symqsl (TODO-031). Plain ES module, no build step, no dependencies.
// Everything shown here comes from the symqsl API and, ultimately, from whoever issued a card, so
// it is only ever inserted with textContent (never innerHTML) and passed through displaySafe().

import { decodeMessage, displaySafe } from './display.js';

const HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = displaySafe(String(text));
  if (className) node.className = className;
  return node;
}

// Our own bilingual texts ("日本語 / English"): the English part goes in a lang="en" span so screen
// readers pronounce it as English (TODO-045). Only for the page's own strings — server text still
// goes through element() alone. Both parts are set with textContent.
function bilingual(tag, text, className) {
  const node = element(tag, undefined, className);
  const split = String(text).indexOf(' / ');
  if (split < 0) {
    node.textContent = displaySafe(String(text));
    return node;
  }
  const english = document.createElement('span');
  english.lang = 'en';
  english.textContent = displaySafe(String(text).slice(split + 3));
  node.append(displaySafe(String(text).slice(0, split + 3)), english);
  return node;
}

// Our own bilingual words, then the server's text on its own (never inside the lang="en" part).
function loadFailed(error) {
  const node = bilingual('p', '取得できませんでした / Could not load:', 'error');
  node.append(' ', element('span', error.message));
  return node;
}

function table(rows) {
  const tableNode = document.createElement('table');
  for (const [label, value] of rows) {
    if (value === undefined || value === null || value === '') continue;
    const header = bilingual('th', label);
    header.scope = 'row';
    const row = document.createElement('tr');
    row.append(header, element('td', value));
    tableNode.append(row);
  }
  return tableNode;
}

async function getJson(path) {
  const response = await fetch(path, { headers: { Accept: 'application/json' } });
  let body;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const message = body && typeof body.error === 'string' ? body.error : response.statusText;
    const error = new Error(`${response.status}: ${message}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

/**
 * Runs `load` for a form submission, ignoring its result if the same form was submitted again
 * before it finished — so a slow earlier answer can never replace a newer one (qa-critic finding).
 * The button is disabled meanwhile.
 */
function latestOnly(formId, load) {
  let latest = 0;
  const form = document.getElementById(formId);
  const button = form.querySelector('button');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const request = ++latest;
    button.disabled = true;
    void load(() => request === latest).finally(() => {
      if (request === latest) button.disabled = false;
    });
  });
}

const STATE_LABELS = {
  awaiting_approval: '承認待ち / Awaiting approval',
  approved: '承認済み（確定） / Approved (confirmed)',
  rejected_or_expired: '失効または拒否 / Expired or rejected',
};

const FIELD_LABELS = [
  ['fromCallsign', '発行局（発行局の自己申告・未検証） / From (issuer’s own claim, unverified)'],
  ['toCallsign', '交信相手局（発行局の自己申告・未検証） / To (issuer’s own claim, unverified)'],
  ['qsoDateTimeUtc', '交信日時（UTC） / QSO time (UTC)'],
  ['band', 'バンド / Band'],
  ['frequencyMhz', '周波数（MHz） / Frequency (MHz)'],
  ['mode', 'モード / Mode'],
  ['rstSent', '送ったレポート / RST sent'],
  ['rstReceived', '受けたレポート / RST received'],
  ['gridLocator', 'グリッドロケータ / Grid locator'],
  ['dxccEntity', 'DXCC'],
  ['cqZone', 'CQゾーン / CQ zone'],
  ['ituZone', 'ITUゾーン / ITU zone'],
  ['comment', 'コメント / Comment'],
];

function cardDataRows(data) {
  if (typeof data !== 'object' || data === null) return [];
  return FIELD_LABELS.map(([key, label]) => [label, typeof data[key] === 'string' ? data[key] : undefined]);
}

async function lookUp(isLatest) {
  const output = document.getElementById('lookup-result');
  const hash = document.getElementById('lookup-hash').value.trim();
  if (!HASH_PATTERN.test(hash)) {
    output.replaceChildren(bilingual('p', 'IDは64桁の16進数です。 / The ID must be 64 hex digits.', 'error'));
    return;
  }
  output.replaceChildren(bilingual('p', '問い合わせ中… / Loading…', 'note'));
  let card;
  try {
    card = await getJson(`/qsl/${hash}`);
  } catch (error) {
    if (!isLatest()) return;
    output.replaceChildren(loadFailed(error));
    if (error.status === 409) {
      output.prepend(
        bilingual(
          'p',
          'このIDの記録は、symqslのQSLカード（発行局と交信相手局の双方が署名したもの）ではありません。 / This ID is not a symqsl QSL card (one signed by both the issuing and the contacted station).',
          'warning',
        ),
      );
    }
    return;
  }
  if (!isLatest()) return;
  output.replaceChildren(
    table([
      ['ID', card.aggregateTransactionHash],
      ['状態 / State', STATE_LABELS[card.state] ?? card.state],
      ['確定ブロック高 / Confirmed at height', card.confirmedAtHeight],
      ['発行アカウント（公開鍵） / Issuing account (public key)', card.issuerPublicKey],
      ['承認アカウント（公開鍵） / Approving account (public key)', card.approverPublicKey],
      ...cardDataRows(card.data),
    ]),
  );
  if (card.state === 'approved') {
    output.append(
      bilingual(
        'p',
        'ブロックチェーンが保証するのは、上の2つのアカウントがこの内容に署名したことです。コールサインは発行局の自己申告で、symqslは検証していません。 / The blockchain attests that the two accounts above signed this content. The callsigns are the issuer’s own claim; symqsl does not verify them.',
        'note',
      ),
    );
  } else if (card.state === 'awaiting_approval') {
    output.append(
      bilingual(
        'p',
        '承認はCLIで行ってください / Approve with the CLI: npm run client -- approve ' + card.aggregateTransactionHash,
        'note',
      ),
    );
  }
}

async function listPending(isLatest) {
  const output = document.getElementById('pending-result');
  output.replaceChildren(bilingual('p', '問い合わせ中… / Loading…', 'note'));
  const address = document.getElementById('pending-address').value.trim();
  let list;
  try {
    list = await getJson(`/qsl/pending?${new URLSearchParams({ address })}`);
  } catch (error) {
    if (isLatest()) {
      output.replaceChildren(loadFailed(error));
    }
    return;
  }
  if (!isLatest()) return;
  const { cards, truncated } = list;
  output.replaceChildren();
  if (truncated) {
    output.append(
      bilingual(
        'p',
        '一覧が不完全な可能性があります。発行局からIDを受け取り、CLIの approve <ID> で承認してください。 / This list may be incomplete; ask the issuer for the ID and run approve <ID> with the CLI.',
        'warning',
      ),
    );
  }
  if (!Array.isArray(cards) || cards.length === 0) {
    output.append(bilingual('p', '承認待ちのQSLカードは見つかりませんでした。 / No pending QSL cards found.'));
    return;
  }
  for (const card of cards) {
    const box = element('div', undefined, 'card');
    box.append(bilingual('p', '未検証 / UNVERIFIED', 'warning'));
    const data = decodeMessage(card.message);
    box.append(
      table([
        ['ID', card.aggregateTransactionHash],
        ['発行アカウント（公開鍵） / Issuing account (public key)', card.signerPublicKey],
        ...cardDataRows(data),
      ]),
    );
    if (data === undefined) {
      box.append(
        bilingual(
          'p',
          '内容を読み取れません。QSLカードとして承認できない可能性が高い記録です。 / The content could not be decoded; this is most likely not an approvable QSL card.',
          'error',
        ),
      );
    } else {
      box.append(
        bilingual(
          'p',
          '自局が発行したカードなら、相手局の承認待ちです（自局での操作は不要です）。自局宛てなら、CLIで確認・承認してください / If you issued this card, it is waiting for the other station (nothing for you to do). If it is addressed to you, verify and approve with the CLI: npm run client -- approve ' +
            card.aggregateTransactionHash,
          'note',
        ),
      );
    }
    output.append(box);
  }
}

latestOnly('lookup-form', lookUp);
latestOnly('pending-form', listPending);
