'use strict';

// Hash the exact UTF-8 content. Callers choose any normalization or framing.
const KBDigest = (() => {
  const crypto = typeof require === 'function' ? require('node:crypto') : null;

  // FIPS 180-4 sections 4.2.2 and 6.2 for the isolated connector host.
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  function compress(state, w) {
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a,b,c,d,e,f,g,h] = state;
    for (let i = 0; i < 64; i++) {
      const sum1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const sum0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t1 = h + sum1 + ((e & f) ^ (~e & g)) + K[i] + w[i];
      const t2 = sum0 + ((a & b) ^ (a & c) ^ (b & c));
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d;
    state[4] += e; state[5] += f; state[6] += g; state[7] += h;
  }

  function sha256(text) {
    if (typeof text !== 'string') throw TypeError('Expected text for KB digest');
    if (crypto) return crypto.createHash('sha256').update(text, 'utf8').digest('hex');

    const state = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ]);
    const w = new Uint32Array(64);
    let bytes = 0;
    // Stream into the first 16 big-endian words to bound memory per article.
    function put(byte) {
      w[(bytes >>> 2) & 15] |= byte << (24 - 8 * (bytes & 3));
      if ((++bytes & 63) === 0) {
        compress(state, w);
        w.fill(0, 0, 16);
      }
    }
    for (let i = 0; i < text.length; i++) {
      let cp = text.codePointAt(i);
      if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
      if (cp < 0x80) {
        put(cp);
        continue;
      }
      if (cp < 0x800) put(0xc0 | (cp >>> 6));
      else {
        if (cp < 0x10000) put(0xe0 | (cp >>> 12));
        else {
          i++;
          put(0xf0 | (cp >>> 18));
          put(0x80 | ((cp >>> 12) & 63));
        }
        put(0x80 | ((cp >>> 6) & 63));
      }
      put(0x80 | (cp & 63));
    }
    const bits = bytes * 8;
    put(0x80);
    while ((bytes & 63) !== 56) put(0);
    w[14] = Math.floor(bits / 0x100000000);
    w[15] = bits;
    compress(state, w);
    return Array.from(state, word => word.toString(16).padStart(8, '0')).join('');
  }
  return {sha256};
})();
if (typeof module !== 'undefined') module.exports = KBDigest;
