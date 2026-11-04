import { describe, expect, test } from "bun:test";
import {
  AMOUNT_FACTOR,
  fromApiAmount,
  parseLinkSn,
  sanitizeLinkName,
  toApiAmount,
} from "../src/lib/payment-link";

describe("konversi nominal Payment Link", () => {
  test("rupiah dikali 100.000 saat dikirim ke API", () => {
    expect(toApiAmount(1001)).toBe(100100000);
    expect(toApiAmount(15000)).toBe(1500000000);
    expect(toApiAmount(1)).toBe(AMOUNT_FACTOR);
  });

  test("nominal API dibagi 100.000 saat dibaca", () => {
    expect(fromApiAmount(100100000)).toBe(1001);
    expect(fromApiAmount(129300000)).toBe(1293);
    expect(fromApiAmount(undefined)).toBe(0);
  });

  test("bolak-balik tetap konsisten", () => {
    for (const rupiah of [1, 999, 1293, 1001, 99_999_999]) {
      expect(fromApiAmount(toApiAmount(rupiah))).toBe(rupiah);
    }
  });

  test("hasil konversi selalu rupiah bulat", () => {
    expect(fromApiAmount(toApiAmount(1000.5))).toBe(1001);
    expect(fromApiAmount(100050)).toBe(1); // 1.0005 rupiah -> dibulatkan
  });
});

describe("parseLinkSn", () => {
  test("mengambil SN dari URL checkout", () => {
    expect(parseLinkSn("https://shopeepay.co.id/checkout/SPISbwzYSQPDrp")).toBe("SPISbwzYSQPDrp");
  });

  test("URL tidak dikenal menghasilkan string kosong", () => {
    expect(parseLinkSn("https://example.com/foo")).toBe("");
    expect(parseLinkSn(undefined)).toBe("");
    expect(parseLinkSn("")).toBe("");
  });
});

describe("sanitizeLinkName", () => {
  test("membuang karakter yang ditolak API", () => {
    // API hanya menerima [A-Za-z0-9 _#-]; titik & garis miring ditolak.
    expect(sanitizeLinkName("Order #12.34/BC", 0)).toBe("Order #12 34 BC");
  });

  test("mempertahankan karakter yang diizinkan", () => {
    expect(sanitizeLinkName("Order #12-ABC_9", 0)).toBe("Order #12-ABC_9");
  });

  test("nama terlalu pendek diganti fallback", () => {
    const name = sanitizeLinkName("ab", 1700000000000);
    expect(name.startsWith("Order ")).toBe(true);
    expect(name.length).toBeGreaterThanOrEqual(3);
  });

  test("nama kosong diganti fallback", () => {
    expect(sanitizeLinkName(undefined, 42)).toBe("Order 42");
  });

  test("nama panjang dipotong sampai 100 karakter", () => {
    const name = sanitizeLinkName("A".repeat(150), 0);
    expect(name).toHaveLength(100);
  });
});
