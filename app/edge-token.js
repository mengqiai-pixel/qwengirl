/* Sec-MS-GEC v2 令牌生成 —— 移植自 edge-tts 7.3.x (rany2/edge-tts) drm.py
 * 仅用于 Edge TTS 鉴权，不是通用哈希，勿作他用。 */
const MASK = 0xFFFFFFFF;
const add = (...v) => v.reduce((a, b) => (a + b) & MASK, 0);
const rol16 = v => ((v << 16) | (v >>> 16)) & MASK;
const rotr = (v, n) => (((v >>> n) | (v << (32 - n))) & MASK) | 0;

const SIGMA0_ADJ = 0x059C0B80, SIGMA1_ADJ = 0x000B92C0, SHA256_ADJ = 0xC9DC06A7;
const CS64_FACTOR = 0x82893933, CS64_ADJ0 = 0xF2F90B1A, CS64_ADJ1 = 0x0B1A0000;
const INITIAL = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
const MIDSTATE = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2];
const SCHEDULE = [
  0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
  0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564,
];
const K = [
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];
const K14 = K.slice(); K14[14] = SHA256_ADJ;

const COEFFS = [
  [0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038], [0xC89C5933, 0xB328CBDF],
  [0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C], [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB],
  [0x06064CF3, 0xFA51A3DA], [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61],
  [0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167],
];

const sigma0 = v => (((v >>> 7) ^ (v << 25) ^ (v >>> 18) ^ (v << 14) ^ (v >>> 3)) & MASK) | 0;
const sigma1 = v => (((v >>> 17) ^ (v << 15) ^ (v >>> 19) ^ (v << 13) ^ (v >>> 10)) & MASK) | 0;

function expandSchedule(words, firstWord = 16) {
  for (let index = firstWord; index < 64; index++) {
    const x = words[index - 2], y = words[index - 15];
    const s1 = sigma1(x), s0 = sigma0(y);
    words.push(add(s1, words[index - 7], s0, words[index - 16]));
  }
}

function rounds(state, words, firstRound) {
  const KK = firstRound === 14 ? K14 : K;
  let [a, b, c, d, e, f, g, h] = state;
  for (let i = firstRound; i < 64; i++) {
    const t1 = add(h, rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), g ^ (e & (f ^ g)), KK[i], words[i]);
    const t2 = add((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)), (a & b) | (c & (a | b)));
    h = g; g = f; f = e; e = add(d, t1);
    d = c; c = b; b = a; a = add(t1, t2);
  }
  return [a, b, c, d, e, f, g, h];
}

function midstateInit(data7) {
  const words = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  words.push((data7[0] << 16) | (data7[1] << 8) | data7[2]);
  words.push(data7.readUInt32BE(3));
  for (let index = 16; index < 30; index++) {
    let value = SCHEDULE[index - 16];
    if (index - 2 >= 14) value += index === 16 ? (sigma1(words[index - 2]) ^ SIGMA1_ADJ) : sigma1(words[index - 2]);
    if (index - 7 >= 14) value += words[index - 7];
    if (index - 15 >= 14) value += index === 29 ? (sigma0(words[index - 15]) ^ SIGMA0_ADJ) : sigma0(words[index - 15]);
    words.push(value & MASK);
  }
  words.push(add(sigma1(words[28]), words[23], sigma0(words[15]), words[14], SHA256_ADJ - K[14]) & MASK);
  expandSchedule(words, 31);
  const working = rounds(MIDSTATE, words, 14);
  return INITIAL.map((v, i) => add(v, working[i]));
}

function sha256Digest(data) {
  const length = 57 + data.length;
  const pad0 = ((55 - length) % 64 + 64) % 64;
  const padded = Buffer.concat([data.slice(7), Buffer.from([0x80]), Buffer.alloc(pad0)]);
  const lenBuf = Buffer.alloc(8); lenBuf.writeBigUInt64BE(BigInt(length) * 8n);
  const all = Buffer.concat([padded, lenBuf]);
  const state = midstateInit(data.slice(0, 7));
  for (let offset = 0; offset < all.length; offset += 64) {
    const words = [];
    for (let i = 0; i < 16; i++) words.push(all.readUInt32BE(offset + i * 4));
    expandSchedule(words, 16);
    const working = rounds(state, words, 0);
    for (let i = 0; i < 8; i++) state[i] = add(state[i], working[i]);
  }
  const out = Buffer.alloc(32);
  state.forEach((w, i) => out.writeUInt32BE(w >>> 0, i * 4));
  return out;
}

function wordsLE4Even(data) {
  const padded = data.length % 4 ? Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))]) : data;
  const words = [];
  for (let i = 0; i < padded.length; i += 4) words.push(padded.readUInt32LE(i));
  if (words.length % 2) words.push(0);
  return words;
}

function cs64Digest(data, digest) {
  let keyA = digest.readUInt32LE(0) | 1, keyB = digest.readUInt32LE(4) | 1;
  const factors = [Math.imul(keyA, CS64_FACTOR) & MASK, Math.imul(keyB, CS64_FACTOR) & MASK];
  const terms = COEFFS.map((c, i) => Math.imul(c[0], factors[i % 2]) & MASK);
  const offsets = COEFFS.map(c => c[1]);
  wordsLE4Even(Buffer.concat([Buffer.from([0]), data])).forEach((word, index) => {
    let term = Math.imul(word, index % 2 === 0 ? keyA : keyB) & MASK;
    let offset = Math.imul(rol16(word), index % 2 === 0 ? 0xEF0569FB : 0xC31713DB) & MASK;
    if (index === 0) { term = add(term, Math.imul(CS64_ADJ0, factors[0]) & MASK); offset = add(offset, CS64_ADJ1); }
    terms.push(term); offsets.push(offset);
  });
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index], y = terms[index + 1];
    let t = rol16(add(offsets[index], x));
    let q = Math.imul(t, 0x76F50F34) & MASK;
    swapAcc = add(swapAcc, add(Math.imul(rol16(q), 0xC3EFEA97), q) & MASK);
    t = rol16(add(offsets[index + 1], y));
    q = Math.imul(t, 0x1881CE3C) & MASK;
    swapLast = add(Math.imul(rol16(q), 0x35BD1EC9), q) & MASK;
    swapAcc = add(swapAcc, swapLast);

    state = add(Math.imul(state, keyA), x) & MASK;
    state = Math.imul(rol16(state), 0xCF98B111) & MASK;
    state = Math.imul(rol16(state), 0x87085B9F) & MASK;
    state = Math.imul(rol16(state), 0x12CEB96D) & MASK;
    state = Math.imul(rol16(state), 0x257E1D83) & MASK;
    acc = add(acc, state);
    t = add(Math.imul(state, keyB), y) & MASK;
    t = Math.imul(rol16(t), 0xA27416F5) & MASK;
    t = Math.imul(rol16(t), 0xD38396FF) & MASK;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7C932B89) & MASK), 0xBFA49F69) & MASK;
    acc = add(acc, state);
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function tokenHash(data) {
  const digest = sha256Digest(data);
  const [w0, w1] = cs64Digest(data, digest);
  const cs64 = Buffer.alloc(8); cs64.writeUInt32LE(w0, 0); cs64.writeUInt32LE(w1, 4);
  return [cs64.toString('hex').toUpperCase(), digest.toString('hex').toUpperCase()];
}

function generateSecMsGecV2(unixSeconds) {
  let ticks = Math.floor(unixSeconds !== undefined ? unixSeconds : Date.now() / 1000);
  ticks += 11644473600;
  ticks -= ticks % 300;
  const str = (BigInt(ticks) * 10000000n).toString() + '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
  const [cs64, sha] = tokenHash(Buffer.from(str, 'ascii'));
  return cs64 + '-' + sha;
}

module.exports = { generateSecMsGecV2 };
