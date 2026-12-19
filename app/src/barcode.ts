// What a comic barcode says. Pure functions, so they can be tested without a browser.
//
// A US comic carries a 12-digit UPC-A (the series) and a 5-digit add-on beside it:
// the issue number (3 digits), the cover (1 digit) and the printing (1 digit).
// "75960608954700111" is series 759606089547, issue 1, cover A, first printing.

export interface ComicBarcode {
  /** The 12-digit UPC-A. */
  upc: string;
  /** The 5-digit add-on, or null when it wasn't read. */
  addOn: string | null;
  /** What the lookup gets: the UPC plus the add-on when there is one. */
  digits: string;
  issue: number | null;
  cover: number | null;
  printing: number | null;
}

/** A UPC-A or EAN-13 check digit is right. */
export function checkDigitOk(code: string): boolean {
  if (!/^\d{12,13}$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  // Weights run 3, 1, 3, ... from the digit next to the check digit.
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/**
 * Turns a reader's text into a comic barcode, or null for anything that isn't one.
 * Accepts a 12-digit UPC-A, the same as a 13-digit EAN starting with 0, and either
 * followed by a 5-digit add-on (with or without a space). Other EANs (ISBNs on trade
 * paperbacks, European comics) are not comic UPCs and return null.
 */
export function parseComicBarcode(text: string, addOnText?: string | null): ComicBarcode | null {
  const raw = text.replace(/\s+/g, '');
  let addOn: string | null = addOnText?.replace(/\D/g, '') || null;
  const m = /^(\d{12,13})(\d{5})?$/.exec(raw);
  if (!m) return null;
  let main = m[1];
  if (m[2] && !addOn) addOn = m[2];
  if (main.length === 13) {
    if (!main.startsWith('0')) return null;
    main = main.slice(1);
  }
  if (!checkDigitOk(main)) return null;
  if (addOn && !/^\d{5}$/.test(addOn)) addOn = null;
  return {
    upc: main,
    addOn,
    digits: main + (addOn ?? ''),
    issue: addOn ? Number(addOn.slice(0, 3)) : null,
    cover: addOn ? Number(addOn[3]) : null,
    printing: addOn ? Number(addOn[4]) : null,
  };
}

/** "Issue 181, cover B, 2nd printing", for what was read before the lookup answers. */
export function describeBarcode(b: ComicBarcode): string {
  if (!b.addOn) return `Barcode ${b.upc}`;
  const parts = [`Issue ${b.issue}`];
  if (b.cover && b.cover > 1) parts.push(`cover ${String.fromCharCode(64 + Math.min(b.cover, 26))}`);
  if (b.printing && b.printing > 1) parts.push(`${ordinal(b.printing)} printing`);
  return parts.join(', ');
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${s}`;
}

/**
 * Ignores the same barcode while it stays in view, and for a few seconds after.
 * A barcode seen again later than that counts as another copy.
 */
export class DuplicateGuard {
  private seen = new Map<string, number>();
  private quietMs: number;
  constructor(quietMs = 4000) {
    this.quietMs = quietMs;
  }

  /** True when this read should count. Every read, counted or not, restarts the quiet time. */
  accept(digits: string, now = Date.now()): boolean {
    const last = this.seen.get(digits);
    this.seen.set(digits, now);
    if (this.seen.size > 200) {
      for (const [k, t] of this.seen) if (now - t > this.quietMs) this.seen.delete(k);
    }
    return last === undefined || now - last > this.quietMs;
  }

  /**
   * A UPC was seen without its add-on: keep every counted barcode of that UPC quiet too,
   * so a comic held in view isn't counted again when the add-on drops in and out.
   * Returns true when such a comic was just counted (so there is nothing to wait for).
   */
  touchUpc(upc: string, now = Date.now()): boolean {
    let counted = false;
    for (const [k, t] of this.seen) {
      if (k.startsWith(upc) && k.length > upc.length && now - t <= this.quietMs) {
        this.seen.set(k, now);
        counted = true;
      }
    }
    return counted;
  }

  /** Forget a barcode, so the next read of it counts (used by "+1 copy"). */
  forget(digits: string) {
    this.seen.delete(digits);
  }
}
