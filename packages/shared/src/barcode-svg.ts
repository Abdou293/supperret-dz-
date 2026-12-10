import { hasValidGs1Checksum } from './barcode.js';

/**
 * Barcode drawing for labels: EAN-13 when the code is one, Code 128-B for
 * anything else printable. Pure string -> SVG, so it is testable and needs no
 * font or image library.
 */

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** The 95 modules of an EAN-13 symbol as a string of 0/1. */
export function ean13Modules(code: string): string {
  if (!/^\d{13}$/.test(code) || !hasValidGs1Checksum(code)) throw new RangeError('not a valid EAN-13');
  const parity = PARITY[Number(code[0])] as string;
  let out = '101';
  for (let i = 0; i < 6; i += 1) {
    const d = Number(code[i + 1]);
    out += (parity[i] === 'L' ? L : G)[d] as string;
  }
  out += '01010';
  for (let i = 7; i < 13; i += 1) out += R[Number(code[i])] as string;
  return `${out}101`;
}

const C128 = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100', '10001001100', '10011001000', '10011000100', '10001100100', '11001001000',
  '11001000100', '11000100100', '10110011100', '10011011100', '10011001110', '10111001100', '10011101100', '10011100110', '11001110010', '11001011100',
  '11001001110', '11011100100', '11001110100', '11101101110', '11101001100', '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
  '11011011000', '11011000110', '11000110110', '10100011000', '10001011000', '10001000110', '10110001000', '10001101000', '10001100010', '11010001000',
  '11000101000', '11000100010', '10110111000', '10110001110', '10001101110', '10111011000', '10111000110', '10001110110', '11101110110', '11010001110',
  '11000101110', '11011101000', '11011100010', '11011101110', '11101011000', '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
  '11101111010', '11001000010', '11110001010', '10100110000', '10100001100', '10010110000', '10010000110', '10000101100', '10000100110', '10110010000',
  '10110000100', '10011010000', '10011000010', '10000110100', '10000110010', '11000010010', '11001010000', '11110111010', '11000010100', '10001111010',
  '10100111100', '10010111100', '10010011110', '10111100100', '10011110100', '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
  '11011110110', '11110110110', '10101111000', '10100011110', '10001011110', '10111101000', '10111100010', '11110101000', '11110100010', '10111011110',
  '10111101110', '11101011110', '11110101110', '11010000100', '11010010000', '11010011100',
];
const C128_STOP = '1100011101011';

/** Modules of a Code 128-B symbol for printable ASCII (32..126). */
export function code128Modules(text: string): string {
  if (text.length === 0 || text.length > 40) throw new RangeError('code 128 text must be 1..40 characters');
  let sum = 104;
  let out = C128[104] as string;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i) - 32;
    if (c < 0 || c > 94) throw new RangeError('code 128-B supports printable ASCII only');
    sum += c * (i + 1);
    out += C128[c] as string;
  }
  out += C128[sum % 103] as string;
  return out + C128_STOP;
}

/** The modules for whichever symbology fits, or null when the text cannot be drawn. */
export function barcodeModules(code: string): { modules: string; kind: 'ean13' | 'code128' } | null {
  try {
    if (/^\d{13}$/.test(code) && hasValidGs1Checksum(code)) return { modules: ean13Modules(code), kind: 'ean13' };
    return { modules: code128Modules(code), kind: 'code128' };
  } catch {
    return null;
  }
}

/** An SVG that scales to its container; `quiet` modules of white margin each side. */
export function barcodeSvg(code: string, heightPx = 40): string {
  const m = barcodeModules(code);
  if (m === null) return '';
  const quiet = 10;
  const width = m.modules.length + quiet * 2;
  let bars = '';
  let i = 0;
  while (i < m.modules.length) {
    if (m.modules[i] === '1') {
      let j = i;
      while (j < m.modules.length && m.modules[j] === '1') j += 1;
      bars += `M${i + quiet} 0h${j - i}v${heightPx}h-${j - i}z`;
      i = j;
    } else i += 1;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${heightPx}" preserveAspectRatio="none" shape-rendering="crispEdges" style="width:100%;height:${heightPx}px"><path d="${bars}" fill="#000"/></svg>`;
}
