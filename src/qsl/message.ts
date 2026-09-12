import type { QslCardData } from './types.js';

// Symbol transfer messages are raw bytes; a leading 0x00 byte is the network-wide convention
// (used by explorers and wallets) for "this message is plain UTF-8 text", as opposed to 0x01
// for messages encrypted with MessageEncoder.
const PLAIN_MESSAGE_MARKER = 0;

export function encodeQslMessage(data: QslCardData): Uint8Array {
  const json = JSON.stringify(data);
  return new Uint8Array([PLAIN_MESSAGE_MARKER, ...new TextEncoder().encode(json)]);
}

export function decodeQslMessage(messageHex: string): QslCardData {
  const bytes = Uint8Array.from(Buffer.from(messageHex, 'hex'));
  if (bytes.length === 0) {
    throw new Error('QSL message is empty');
  }
  if (bytes[0] !== PLAIN_MESSAGE_MARKER) {
    throw new Error(`Unsupported QSL message marker byte: 0x${bytes[0].toString(16)}`);
  }
  const json = new TextDecoder().decode(bytes.subarray(1));
  return JSON.parse(json) as QslCardData;
}
