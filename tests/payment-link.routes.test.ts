import { afterEach, describe, expect, test } from "bun:test";
import { app } from "../src/app";
import { state } from "../src/config";

const KEY = "test-key-123";
const BASE = "http://localhost";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const jsonOf = async (res: Response): Promise<any> => res.json();

const get = (path: string, key?: string) =>
  app.handle(
    new Request(BASE + path, key ? { headers: { "X-API-Key": key } } : undefined),
  );

const post = (path: string, body: unknown, key?: string) =>
  app.handle(
    new Request(BASE + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "X-API-Key": key } : {}),
      },
      body: JSON.stringify(body),
    }),
  );

const realFetch = globalThis.fetch;
const asFetch = (fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) =>
  fn as unknown as typeof fetch;

const jsonResponse = (payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

interface RouteMap {
  create?: unknown;
  detail?: unknown;
  deactivate?: unknown;
  landing?: unknown;
  result?: unknown;
  stores?: unknown;
}

/** Mock API Payment Link; mencatat request terakhir untuk diperiksa. */
function mockPaymentLink(routes: RouteMap) {
  const calls: Array<{ url: string; body: any; headers: Record<string, string> }> = [];

  globalThis.fetch = asFetch(async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers: Record<string, string> = {};
    new Headers(init?.headers as Record<string, string>).forEach((v, k) => {
      headers[k] = v;
    });
    calls.push({ url, body, headers });

    if (url.includes("get-merchant-store-list")) {
      return jsonResponse(routes.stores ?? { code: 0, data: { stores: [{ store_id: 111, store_name: "Toko A", merchant_id: 9 }] } });
    }
    if (url.includes("/create")) return jsonResponse(routes.create);
    if (url.includes("/get-detail")) return jsonResponse(routes.detail);
    if (url.includes("/deactivate")) return jsonResponse(routes.deactivate ?? { code: 0, data: {} });
    if (url.includes("landing-page/get")) return jsonResponse(routes.landing);
    if (url.includes("result-page/get")) return jsonResponse(routes.result);
    return jsonResponse({ code: 99999, msg: "unexpected url" });
  });

  return calls;
}

const createdOk = {
  code: 0,
  data: {
    payment_link: "https://shopeepay.co.id/checkout/SPNewLink123",
    link_name: "Order 123",
    link_expire_time: 1_800_000_000,
    amount: 100100000,
  },
};

afterEach(() => {
  globalThis.fetch = realFetch;
  state.storeListCache.clear();
});

describe("POST /create-payment-link", () => {
  test("membuat link dan mengembalikan link_sn + URL", async () => {
    // app.test.ts bisa mengganti token global; set eksplisit agar deterministik.
    state.shopeeToken = "B:dummy-test-token";
    const calls = mockPaymentLink({ create: createdOk });
    const res = await post("/create-payment-link", { amount: 1001, link_name: "Order 123" }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.link_sn).toBe("SPNewLink123");
    expect(body.data.amount).toBe(1001);
    expect(body.data.store_id).toBe(111);

    const createCall = calls.find((c) => c.url.includes("/create"));
    expect(createCall).toBeDefined();
    expect(createCall!.headers["x-tob-token"]).toBe("B:dummy-test-token");
    expect(createCall!.headers["x-store-id"]).toBe("111");
  });

  test("nominal dikirim dalam satuan API (×100.000)", async () => {
    const calls = mockPaymentLink({ create: createdOk });
    await post("/create-payment-link", { amount: 25000 }, KEY);

    const createCall = calls.find((c) => c.url.includes("/create"));
    expect(createCall!.body.data.amount).toBe(2500000000);
  });

  test("nama link disanitasi dan customer_name selalu true", async () => {
    const calls = mockPaymentLink({ create: createdOk });
    await post("/create-payment-link", { amount: 1000, link_name: "Order #12.34" }, KEY);

    const createCall = calls.find((c) => c.url.includes("/create"));
    expect(createCall!.body.data.link_name).toBe("Order #12 34");
    expect(createCall!.body.data.required_customer_data).toEqual({ customer_name: true });
    expect(createCall!.body.data.link_type).toBe(1); // default sekali pakai
  });

  test("store_id dari header X-Store-Id dipakai tanpa query store list", async () => {
    const calls = mockPaymentLink({ create: createdOk });
    await app.handle(
      new Request(BASE + "/create-payment-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": KEY, "X-Store-Id": "777" },
        body: JSON.stringify({ amount: 1000 }),
      }),
    );

    expect(calls.some((c) => c.url.includes("get-merchant-store-list"))).toBe(false);
    const createCall = calls.find((c) => c.url.includes("/create"));
    expect(createCall!.headers["x-store-id"]).toBe("777");
  });

  test("menerima form-urlencoded (nilai string dari Postman)", async () => {
    const calls = mockPaymentLink({ create: createdOk });
    const res = await app.handle(
      new Request(BASE + "/create-payment-link", {
        method: "POST",
        headers: {
          "X-API-Key": KEY,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "amount=1123&link_name=orderyaw&direct_card=false&customer_name=ucup",
      }),
    );
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    const createCall = calls.find((c) => c.url.includes("/create"));
    expect(createCall!.body.data.amount).toBe(112300000);
  });

  test('direct_card "true" sebagai string tetap dianggap true', async () => {
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("/create")) return jsonResponse(createdOk);
      if (url.includes("landing-page/get")) {
        return jsonResponse({
          code: 0,
          data: {
            result_page_info: {},
            guest_checkout_channels: [{ channel_id: 8002050, channel_data: "CARD_DATA" }],
            cws_channels: [],
          },
        });
      }
      if (url.includes("make-payment")) {
        return jsonResponse({ code: 0, data: { cws_url: "https://x/pay_gateway?card=1" } });
      }
      if (url.includes("get-merchant-store-list")) {
        return jsonResponse({ code: 0, data: { stores: [{ store_id: 111, store_name: "T" }] } });
      }
      return jsonResponse({ code: 99999 });
    });

    // Persis seperti body Postman mode raw/JSON dengan tanda kutip pada true
    const res = await app.handle(
      new Request(BASE + "/create-payment-link", {
        method: "POST",
        headers: { "X-API-Key": KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ amount: "1123", link_name: "orderyaw", direct_card: "true" }),
      }),
    );
    const body = await jsonOf(res);
    expect(body.success).toBe(true);
    expect(body.data.card_checkout_url).toContain("pay_gateway");
  });

  test("amount kosong ditolak dengan pesan jelas (bukan 'Expected boolean')", async () => {
    const res = await post("/create-payment-link", { link_name: "tanpa-amount" }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toContain("amount");
  });

  test("nominal di luar batas ditolak", async () => {
    const calls = mockPaymentLink({ create: createdOk });
    const res = await post("/create-payment-link", { amount: 100_000_000 }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain("maksimal");
    expect(calls.some((c) => c.url.includes("/create"))).toBe(false);
  });

  test("tanpa amount ditolak 400 oleh validasi", async () => {
    const res = await post("/create-payment-link", {}, KEY);
    expect(res.status).toBe(400);
  });

  test("error API diteruskan sebagai pesan", async () => {
    mockPaymentLink({ create: { code: 300012, msg: "invalid store product code" } });
    const res = await post("/create-payment-link", { amount: 1000 }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(500);
    expect(body.error).toBe("invalid store product code");
  });
});

describe("POST /check-payment-link", () => {
  const paidLanding = {
    code: 0,
    data: { result_page_info: { should_redirect: true, transaction_sn: "ATIMLYjhQPAS2M" } },
  };
  const activeLanding = {
    code: 0,
    data: {
      guest_checkout_channels: [{ channel_id: 8003600 }],
      link_info: { expiry_time: 1_800_000_000 },
      result_page_info: {},
    },
  };
  const inactiveLanding = {
    code: 300240,
    msg: "payment link is no longer accepting any payments",
  };
  const paidResult = {
    code: 0,
    data: {
      transaction_detail: {
        total_amount: 100100000,
        paid_amount: 100100000,
        payment_method: "Kartu Kredit/Debit",
        transaction_id: "ATIMLYjhQPAS2M",
        reference_id: "204920910002576045",
        completed_time: 1_793_170_062,
        transaction_status_display: 1,
        is_created_via_payment_link: true,
        merchant_info: { store_name: "Kamino Minoa", issuer_name: "ShopeePay" },
      },
    },
  };

  test("link yang sudah dibayar kartu kredit terdeteksi lunas", async () => {
    mockPaymentLink({ landing: paidLanding, result: paidResult });
    const res = await post("/check-payment-link", { link_sn: "SPISbwzYSQPDrp" }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.paid).toBe(true);
    expect(body.source).toBe("payment-link");
    expect(body.data.payment_method).toBe("Kartu Kredit/Debit");
    expect(body.data.transaction_sn).toBe("ATIMLYjhQPAS2M");
    expect(body.data.reference_id).toBe("204920910002576045");
    expect(body.data.amount).toBe(1001);
    expect(body.data.status).toBe("success");
  });

  test("link aktif belum dibayar mengembalikan paid:false", async () => {
    mockPaymentLink({ landing: activeLanding });
    const res = await post("/check-payment-link", { link_sn: "SPActive123" }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.paid).toBe(false);
    expect(body.payment_state).toBe("active");
  });

  test("link kedaluwarsa mengembalikan payment_state inactive", async () => {
    mockPaymentLink({ landing: inactiveLanding });
    const res = await post("/check-payment-link", { link_sn: "SPExpired123" }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.paid).toBe(false);
    expect(body.payment_state).toBe("inactive");
  });

  test("transaksi pembayaran yang masih pending tidak dianggap lunas", async () => {
    mockPaymentLink({
      landing: paidLanding,
      result: {
        code: 0,
        data: {
          transaction_detail: { ...paidResult.data.transaction_detail, transaction_status_display: 2 },
        },
      },
    });
    const res = await post("/check-payment-link", { link_sn: "SPPending123" }, KEY);
    const body = await jsonOf(res);

    expect(body.paid).toBe(false);
    expect(body.payment_state).toBe("pending");
  });

  test("transaksi yang sama tidak bisa diklaim dua kali", async () => {
    // SN unik: dedup bersifat global per transaction_sn.
    mockPaymentLink({
      landing: { code: 0, data: { result_page_info: { should_redirect: true, transaction_sn: "ATIDedupOnly1" } } },
      result: {
        code: 0,
        data: {
          transaction_detail: {
            ...paidResult.data.transaction_detail,
            transaction_id: "ATIDedupOnly1",
          },
        },
      },
    });
    const first = await post("/check-payment-link", { link_sn: "SPClaimOnce" }, KEY);
    expect((await jsonOf(first)).paid).toBe(true);

    const second = await post("/check-payment-link", { link_sn: "SPClaimOnce" }, KEY);
    expect((await jsonOf(second)).paid).toBe(false);
  });

  test("link multi-use yang sudah dibayar terdeteksi lewat korelasi transaksi", async () => {
    // Regresi: link multi-use tetap "aktif" setelah dibayar selama kuota tersisa,
    // jadi landing-page tidak memberi sinyal lunas. Harus jatuh ke transaction list.
    const nowSec = Math.floor(Date.now() / 1000);
    globalThis.fetch = asFetch(async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (url.includes("get-merchant-store-list")) {
        return jsonResponse({ code: 0, data: { stores: [{ store_id: 111, store_name: "Toko A", merchant_id: 9 }] } });
      }
      if (url.includes("landing-page/get")) return jsonResponse(activeLanding);
      if (url.includes("/get-detail")) {
        return jsonResponse({
          code: 0,
          data: { amount: 100100000, status: 1, link_create_time: nowSec - 600, link_type: 2 },
        });
      }
      if (url.includes("get-transaction-list")) {
        return jsonResponse({
          code: 0,
          data: {
            list: [
              { transactionId: "other-tx", amount: "5.000", status: 3, createTime: nowSec - 60 },
              { transactionId: "multi-tx", amount: "1.001", status: 3, createTime: nowSec - 120 },
            ],
          },
        });
      }
      if (url.includes("get-transaction-detail")) {
        const orderSn = body?.data?.order_sn;
        const isMatch = orderSn === "multi-tx";
        return jsonResponse({
          code: 0,
          data: isMatch
            ? {
                status: 3,
                amount: 100100000,
                transaction_sn: "multi-tx",
                external_reference_id: "ATbqb2UnJ4xTu",
                payment_link_sn: "SPMultiUse1",
                issuer: "ShopeePay",
                update_time: nowSec - 120,
                extinfo: { payment_channel_setting: { payment_method_name: "Kartu Kredit/Debit" } },
              }
            : { status: 3, amount: 500000000, payment_link_sn: "SPOtherLink", update_time: nowSec },
        });
      }
      return jsonResponse({ code: 99999, msg: "unexpected" });
    });

    const res = await post("/check-payment-link", { link_sn: "SPMultiUse1" }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.paid).toBe(true);
    expect(body.source).toBe("payment-link");
    expect(body.data.transaction_sn).toBe("multi-tx");
    expect(body.data.payment_method).toBe("Kartu Kredit/Debit");
    expect(body.data.amount).toBe(1001);
  });

  test("link multi-use aktif tanpa transaksi tetap paid:false", async () => {
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("get-merchant-store-list")) {
        return jsonResponse({ code: 0, data: { stores: [{ store_id: 111, store_name: "Toko A", merchant_id: 9 }] } });
      }
      if (url.includes("landing-page/get")) return jsonResponse(activeLanding);
      if (url.includes("/get-detail")) {
        return jsonResponse({ code: 0, data: { amount: 100100000, status: 1, link_create_time: 1_700_000_000 } });
      }
      // transaksi ada tapi bukan milik link ini
      if (url.includes("get-transaction-list")) {
        return jsonResponse({
          code: 0,
          data: { list: [{ transactionId: "someone-else", amount: "1.001", status: 3, createTime: 1_700_000_100 }] },
        });
      }
      if (url.includes("get-transaction-detail")) {
        return jsonResponse({ code: 0, data: { status: 3, payment_link_sn: "SPDifferentLink" } });
      }
      return jsonResponse({ code: 99999, msg: "unexpected" });
    });

    const body = await jsonOf(await post("/check-payment-link", { link_sn: "SPMultiIdle" }, KEY));
    expect(body.paid).toBe(false);
    expect(body.payment_state).toBe("active");
  });

  test("error API tidak dikenal diteruskan sebagai 500", async () => {
    mockPaymentLink({ landing: { code: 99701, msg: "Invalid parameter" } });
    const res = await post("/check-payment-link", { link_sn: "SPBadLink" }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe("Invalid parameter");
  });

  test("link_sn wajib diisi", async () => {
    const res = await post("/check-payment-link", {}, KEY);
    expect(res.status).toBe(400);
  });

  test("endpoint terproteksi API key", async () => {
    const res = await post("/check-payment-link", { link_sn: "SPAny" });
    expect(res.status).toBe(401);
  });
});

describe("GET /payment-link/:linkSn", () => {
  const detail = {
    code: 0,
    data: {
      link_name: "Testing",
      amount: 1000000000,
      link_type: 1,
      validity_period: 1800,
      status: 2,
      link_expire_time: 1_793_171_693,
      payment_link_url: "https://shopeepay.co.id/checkout/SPISbwzYSQPDrp",
    },
  };

  test("menggabungkan detail portal dengan status publik", async () => {
    mockPaymentLink({
      detail,
      landing: { code: 0, data: { result_page_info: { should_redirect: true, transaction_sn: "ATIML1" } } },
    });
    const res = await get("/payment-link/SPISbwzYSQPDrp", KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.data.amount).toBe(10000);
    expect(body.data.link_status).toBe("inactive");
    expect(body.data.payment_state).toBe("paid");
    expect(body.data.transaction_sn).toBe("ATIML1");
  });

  test("link aktif dilaporkan active", async () => {
    mockPaymentLink({
      detail: { code: 0, data: { ...detail.data, status: 1 } },
      landing: { code: 0, data: { guest_checkout_channels: [], result_page_info: {} } },
    });
    const body = await jsonOf(await get("/payment-link/SPActive", KEY));

    expect(body.data.link_status).toBe("active");
    expect(body.data.payment_state).toBe("active");
  });
});

describe("POST /payment-link/:linkSn/checkout-url (deep-link)", () => {
  const activeWithCard = {
    code: 0,
    data: {
      result_page_info: {},
      guest_checkout_channels: [
        { channel_id: 8003600, name: "Bank Transfer (Virtual Account)", channel_data: "VA_DATA" },
        { channel_id: 8002050, name: "Credit / Debit Card", channel_data: "CARD_DATA" },
      ],
      cws_channels: [
        { channel_id: 8002050, channel_data: "CARD_DATA_CWS", channel_item_data: "ITEM_DATA" },
      ],
      link_info: { expiry_time: 1_800_000_000 },
    },
  };

  test("mengembalikan URL form kartu langsung dari make-payment", async () => {
    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = asFetch(async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });

      if (url.includes("landing-page/get")) return jsonResponse(activeWithCard);
      if (url.includes("make-payment")) {
        return jsonResponse({
          code: 0,
          data: {
            cws_url: "https://shopeepay.co.id/checkout/pay_gateway?gateway_payment_method=card&order_sn=123",
            order_info: { order_sn: "123", order_key: "key", medium_index: "mid" },
          },
        });
      }
      return jsonResponse({ code: 99999, msg: "unexpected" });
    });

    const res = await post(
      "/payment-link/SPDeepLink1/checkout-url",
      { customer_name: "Budi" },
      KEY,
    );
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.channel_id).toBe(8002050);
    expect(body.data.checkout_url).toContain("pay_gateway");
    expect(body.data.order_sn).toBe("123");

    const mp = calls.find((c) => c.url.includes("make-payment"));
    expect(mp!.body.data.channel_data).toBe("CARD_DATA");
    expect(mp!.body.data.customer_info.customer_name).toBe("Budi");
  });

  test("channel va ditolak dengan pesan jelas (butuh pilih bank)", async () => {
    const body = await jsonOf(
      await post("/payment-link/SPDeepLink2/checkout-url", { channel: "va" }, KEY),
    );
    expect(body.success).toBe(false);
    expect(body.error).toContain("VA belum didukung");
    expect(body.error).toContain("bank");
  });

  test("link yang sudah dibayar menolak deep-link", async () => {
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("landing-page/get")) {
        return jsonResponse({
          code: 0,
          data: { result_page_info: { should_redirect: true, transaction_sn: "ATI1" } },
        });
      }
      return jsonResponse({ code: 99999 });
    });

    const res = await post("/payment-link/SPPaid1/checkout-url", {}, KEY);
    const body = await jsonOf(res);
    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain("sudah dibayar");
  });

  test("channel tidak tersedia ditolak dengan pesan jelas", async () => {
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("landing-page/get")) {
        return jsonResponse({
          code: 0,
          data: { result_page_info: {}, guest_checkout_channels: [], cws_channels: [] },
        });
      }
      return jsonResponse({ code: 99999 });
    });

    const body = await jsonOf(await post("/payment-link/SPNoCard/checkout-url", {}, KEY));
    expect(body.success).toBe(false);
    expect(body.error).toContain("tidak tersedia");
  });
});

describe("POST /create-payment-link dengan direct_card", () => {
  test("menyertakan card_checkout_url saat direct_card true", async () => {
    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = asFetch(async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });

      if (url.includes("/create")) return jsonResponse(createdOk);
      if (url.includes("landing-page/get")) {
        return jsonResponse({
          code: 0,
          data: {
            result_page_info: {},
            guest_checkout_channels: [
              { channel_id: 8002050, name: "Card", channel_data: "CARD_DATA" },
            ],
            cws_channels: [],
          },
        });
      }
      if (url.includes("make-payment")) {
        return jsonResponse({
          code: 0,
          data: { cws_url: "https://shopeepay.co.id/checkout/pay_gateway?card=1" },
        });
      }
      if (url.includes("get-merchant-store-list")) {
        return jsonResponse({ code: 0, data: { stores: [{ store_id: 111, store_name: "T" }] } });
      }
      return jsonResponse({ code: 99999 });
    });

    const body = await jsonOf(
      await post("/create-payment-link", { amount: 1001, direct_card: true }, KEY),
    );
    expect(body.success).toBe(true);
    expect(body.data.card_checkout_url).toContain("pay_gateway");
    expect(body.data.card_checkout_error).toBeUndefined();
  });

  test("tanpa direct_card tidak memanggil make-payment", async () => {
    const calls: Array<string> = [];
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/create")) return jsonResponse(createdOk);
      if (url.includes("get-merchant-store-list")) {
        return jsonResponse({ code: 0, data: { stores: [{ store_id: 111, store_name: "T" }] } });
      }
      return jsonResponse({ code: 99999 });
    });

    const body = await jsonOf(await post("/create-payment-link", { amount: 1001 }, KEY));
    expect(body.data.card_checkout_url).toBeUndefined();
    expect(calls.some((u) => u.includes("make-payment"))).toBe(false);
  });

  test("kegagalan deep-link tidak menggagalkan pembuatan link", async () => {
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("/create")) return jsonResponse(createdOk);
      if (url.includes("landing-page/get")) {
        return jsonResponse({ code: 0, data: { result_page_info: {}, guest_checkout_channels: [] } });
      }
      if (url.includes("get-merchant-store-list")) {
        return jsonResponse({ code: 0, data: { stores: [{ store_id: 111, store_name: "T" }] } });
      }
      return jsonResponse({ code: 99999 });
    });

    const res = await post("/create-payment-link", { amount: 1001, direct_card: true }, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200); // link tetap berhasil dibuat
    expect(body.success).toBe(true);
    expect(body.data.link_sn).toBe("SPNewLink123");
    expect(body.data.card_checkout_url).toBeUndefined();
    expect(body.data.card_checkout_error).toContain("tidak tersedia");
  });
});

describe("GET /pay/:linkSn (redirect stabil)", () => {
  const activeLanding = {
    code: 0,
    data: {
      result_page_info: {},
      guest_checkout_channels: [{ channel_id: 8002050, channel_data: "CARD_DATA" }],
      cws_channels: [],
    },
  };

  test("mengembalikan 302 ke form kartu", async () => {
    state.checkoutUrlCache.clear();
    let makePaymentCalls = 0;
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("landing-page/get")) return jsonResponse(activeLanding);
      if (url.includes("make-payment")) {
        makePaymentCalls++;
        return jsonResponse({
          code: 0,
          data: { cws_url: `https://shopeepay.co.id/checkout/pay_gateway?order_sn=${makePaymentCalls}` },
        });
      }
      return jsonResponse({ code: 99999 });
    });

    const res = await get("/pay/SPRedirect1");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toContain("pay_gateway");
    expect(makePaymentCalls).toBe(1);
  });

  test("membuka berulang memakai cache (tidak membuat order baru)", async () => {
    state.checkoutUrlCache.clear();
    let makePaymentCalls = 0;
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("landing-page/get")) return jsonResponse(activeLanding);
      if (url.includes("make-payment")) {
        makePaymentCalls++;
        return jsonResponse({
          code: 0,
          data: { cws_url: `https://shopeepay.co.id/checkout/pay_gateway?n=${makePaymentCalls}` },
        });
      }
      return jsonResponse({ code: 99999 });
    });

    const first = await get("/pay/SPCached1");
    const second = await get("/pay/SPCached1");
    const third = await get("/pay/SPCached1");

    // Order hanya dibuat sekali meski dibuka tiga kali — mencegah penumpukan pending.
    expect(makePaymentCalls).toBe(1);
    const loc1 = first.headers.get("Location");
    expect(second.headers.get("Location")).toBe(loc1);
    expect(third.headers.get("Location")).toBe(loc1);
  });

  test("link tidak aktif menampilkan halaman HTML ramah", async () => {
    state.checkoutUrlCache.clear();
    globalThis.fetch = asFetch(async (input) => {
      const url = String(input);
      if (url.includes("landing-page/get")) {
        return jsonResponse({ code: 300240, msg: "payment link is no longer accepting any payments" });
      }
      return jsonResponse({ code: 99999 });
    });

    const res = await get("/pay/SPDeadLink");
    const html = await res.text();

    expect(res.status).toBe(400);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(html).toContain("Pembayaran tidak tersedia");
    expect(html).toContain("shopeepay.co.id/checkout/SPDeadLink");
  });
});

describe("POST /payment-link/:linkSn/deactivate", () => {
  test("menonaktifkan link", async () => {
    const calls = mockPaymentLink({ deactivate: { code: 0, data: {} } });
    const res = await post("/payment-link/SPKill123/deactivate", {}, KEY);
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.data.link_status).toBe("inactive");

    const call = calls.find((c) => c.url.includes("/deactivate"));
    expect(call!.body.data.link_sn).toBe("SPKill123");
  });
});
