// Read-only browser UI for symqsl (TODO-031). Plain ES module, no build step, no dependencies.
// Everything shown here comes from the symqsl API and, ultimately, from whoever issued a card, so
// it is only ever inserted with textContent (never innerHTML) and passed through displaySafe().

const HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * Escapes Unicode control, format and line/paragraph-separator characters (categories Cc, Cf, Zl,
 * Zp) so issuer-written text can't use bidi overrides or invisible characters to read differently
 * from its bytes — the same rule as the CLI's client/displaySafe.ts, keeping layout newlines.
 */
function displaySafe(text) {
  return text.replace(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => {
    const codePoint = char.codePointAt(0) ?? 0;
    return codePoint > 0xffff ? `\\u{${codePoint.toString(16)}}` : `\\u${codePoint.toString(16).padStart(4, '0')}`;
  });
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = displaySafe(String(text));
  if (className) node.className = className;
  return node;
}

function table(rows) {
  const tableNode = document.createElement('table');
  for (const [label, value] of rows) {
    if (value === undefined || value === null || value === '') continue;
    const row = document.createElement('tr');
    row.append(element('th', label), element('td', value));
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
    throw new Error(`${response.status}: ${message}`);
  }
  return body;
}

const STATE_LABELS = {
  awaiting_approval: '承認待ち / Awaiting approval',
  approved: '承認済み（確定） / Approved (confirmed)',
  rejected_or_expired: '失効または拒否 / Expired or rejected',
};

const FIELD_LABELS = [
  ['fromCallsign', '発行局 / From (issuer’s own claim, unverified)'],
  ['toCallsign', '交信相手局 / To'],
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

async function onLookup(event) {
  event.preventDefault();
  const output = document.getElementById('lookup-result');
  output.replaceChildren();
  const hash = document.getElementById('lookup-hash').value.trim();
  if (!HASH_PATTERN.test(hash)) {
    output.append(element('p', 'IDは64桁の16進数です。 / The ID must be 64 hex digits.', 'error'));
    return;
  }
  output.append(element('p', '問い合わせ中… / Loading…', 'note'));
  try {
    const card = await getJson(`/qsl/${hash}`);
    output.replaceChildren(
      table([
        ['ID', card.aggregateTransactionHash],
        ['状態 / State', STATE_LABELS[card.state] ?? card.state],
        ['確定ブロック高 / Confirmed at height', card.confirmedAtHeight],
        ...cardDataRows(card.data),
      ]),
    );
    if (card.state === 'awaiting_approval') {
      output.append(
        element(
          'p',
          '承認はCLIで行ってください / Approve with the CLI: npm run client -- approve ' +
            card.aggregateTransactionHash,
          'note',
        ),
      );
    }
  } catch (error) {
    output.replaceChildren(element('p', `取得できませんでした / Could not load: ${error.message}`, 'error'));
  }
}

/** Decodes a QSL transfer message (hex, leading 0x00 = plain UTF-8 JSON) for display only. */
function decodeMessage(hex) {
  if (typeof hex !== 'string' || !/^(?:[0-9a-fA-F]{2})+$/.test(hex)) return undefined;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  if (bytes[0] !== 0) return undefined;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(1)));
  } catch {
    return undefined;
  }
}

async function onPending(event) {
  event.preventDefault();
  const output = document.getElementById('pending-result');
  output.replaceChildren(element('p', '問い合わせ中… / Loading…', 'note'));
  const address = document.getElementById('pending-address').value.trim();
  try {
    const { cards, truncated } = await getJson(`/qsl/pending?${new URLSearchParams({ address })}`);
    output.replaceChildren();
    if (truncated) {
      output.append(
        element(
          'p',
          '一覧が不完全な可能性があります。発行局からIDを受け取り、CLIの approve <ID> で承認してください。 / This list may be incomplete; ask the issuer for the ID and run approve <ID> with the CLI.',
          'warning',
        ),
      );
    }
    if (!Array.isArray(cards) || cards.length === 0) {
      output.append(element('p', '承認待ちのQSLカードは見つかりませんでした。 / No pending QSL cards found.'));
      return;
    }
    for (const card of cards) {
      const box = element('div', undefined, 'card');
      box.append(element('p', '未検証 / UNVERIFIED', 'warning'));
      box.append(
        table([
          ['ID', card.aggregateTransactionHash],
          ['発行局の公開鍵 / Issuer public key', card.signerPublicKey],
          ...cardDataRows(decodeMessage(card.message)),
        ]),
      );
      box.append(
        element(
          'p',
          'CLIで確認・承認 / Verify and approve with the CLI: npm run client -- approve ' +
            card.aggregateTransactionHash,
          'note',
        ),
      );
      output.append(box);
    }
  } catch (error) {
    output.replaceChildren(element('p', `取得できませんでした / Could not load: ${error.message}`, 'error'));
  }
}

document.getElementById('lookup-form').addEventListener('submit', (event) => void onLookup(event));
document.getElementById('pending-form').addEventListener('submit', (event) => void onPending(event));
