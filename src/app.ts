import { Elysia, t } from "elysia";
import { cors } from "@elysiajs/cors";
import QRCode from "qrcode";
import { config, state } from "./config";
import { logEvent, getLogs } from "./lib/logger";
import { generateDynamicQRIS } from "./lib/qris";
import {
  callShopeeAPI,
  callShopeeDetailAPI,
  callShopeeNotificationAPI,
  formatTransaction,
  parseAmount,
  parsePaymentNotification,
  toWIB,
  type ShopeeTransaction,
} from "./lib/shopee";
import { claim, isClaimed } from "./lib/dedup";
import {
  CARD_CHANNEL_ID,
  createCheckoutDeepLink,
  createPaymentLink,
  DEFAULT_LINK_TYPE,
  deactivatePaymentLink,
  fetchLinkState,
  fetchResultPage,
  findPaymentLinkTransaction,
  getPaymentLinkDetail,
  resolveStoreId,
  VA_CHANNEL_ID,
  type ResultPageTransaction,
} from "./lib/payment-link";

const getReqToken = (headers: Headers) =>
  headers.get("x-shopee-token") || state.shopeeToken;

/**
 * Postman/HTML form mengirim semua nilai sebagai string ("true", "1123"),
 * sementara klien JSON mengirim tipe aslinya. Normalisasi agar keduanya jalan.
 */
const asBool = (value: unknown): boolean | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  const text = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "y", "on"].includes(text)) return true;
  if (["false", "0", "no", "n", "off"].includes(text)) return false;
  return undefined;
};

const asNumber = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(String(value).trim());
  return Number.isFinite(n) ? n : undefined;
};

/** Ambil issuer (metode pembayaran asal) dari detail transaksi. */
async function resolveIssuer(t: ShopeeTransaction, token: string) {
  try {
    const detail = await callShopeeDetailAPI(
      t.displayTransactionId || t.transactionId,
      token,
    );
    if (detail?.code === 0 && detail.data?.issuer) return detail.data.issuer;
  } catch (err) {
    logEvent("WARN", `Gagal mengambil detail ${t.transactionId}: ${(err as Error).message}`);
  }
  return undefined;
}

/**
 * Cari transaksi lunas milik sebuah link lewat transaction list.
 * Mengembalikan null bila belum ada yang cocok (atau gagal, agar tidak
 * memblokir pengecekan utama).
 */
async function findPaidTransactionForLink(
  linkSn: string,
  token: string,
  storeHeader: string | undefined,
): Promise<ResultPageTransaction | null> {
  try {
    const storeId = await resolveStoreId(storeHeader ?? config.storeId, token);
    const detail = await getPaymentLinkDetail(linkSn, storeId, token);

    // Batas bawah: link dibuat sesaat sebelum transaksi pertama masuk.
    const startTime = detail.createdAt
      ? detail.createdAt - 5
      : Math.floor(Date.now() / 1000) - 24 * 3600;

    return await findPaymentLinkTransaction(linkSn, {
      token,
      startTime,
      amount: detail.amount,
    });
  } catch (err) {
    logEvent("WARN", `Korelasi transaksi ${linkSn} gagal: ${(err as Error).message}`);
    return null;
  }
}

/** Klaim pembayaran sebuah link, dengan dedup berbasis transaction_sn. */
function finalizeLinkPayment(
  linkSn: string,
  detail: ResultPageTransaction,
  set: { status?: number | string },
) {
  if (isClaimed(detail.transactionSn)) {
    logEvent("WARN", `Payment Link ${linkSn} sudah pernah diklaim, diabaikan.`);
    return { success: true as const, paid: false as const, payment_state: "paid", link_sn: linkSn };
  }
  claim(detail.transactionSn);

  logEvent(
    "INFO",
    `Payment Link ${linkSn} lunas via ${detail.paymentMethod ?? "unknown"} (${detail.transactionSn}).`,
  );

  return {
    success: true as const,
    paid: true as const,
    source: "payment-link",
    link_sn: linkSn,
    data: {
      transaction_sn: detail.transactionSn,
      reference_id: detail.referenceId,
      amount: detail.amount,
      paid_amount: detail.paidAmount,
      status: detail.status,
      payment_method: detail.paymentMethod,
      issuer: detail.issuer,
      store_name: detail.storeName,
      time: detail.completedTime
        ? toWIB(new Date(detail.completedTime * 1000))
        : null,
    },
  };
}

// ── Routes terproteksi (wajib X-API-Key header atau ?api_key=) ───────────────
const protectedRoutes = new Elysia()
  .onBeforeHandle(({ request, query, set }) => {
    const key =
      request.headers.get("x-api-key") ??
      (query as Record<string, string | undefined>).api_key;
    if (!key || key !== config.apiKey) {
      set.status = 401;
      return { success: false, error: "Invalid or missing API key" };
    }
  })

  .post("/update-token", ({ body }) => {
    state.shopeeToken = body.token;
    logEvent("INFO", "Token updated via API");
    return { success: true, data: { message: "Token updated" } };
  }, {
    body: t.Object({ token: t.String({ minLength: 1 }) }),
  })

  .get("/token-status", () => ({
    success: state.tokenValid,
    data: {
      token_status: state.tokenValid ? "valid" : "invalid",
      message: state.tokenValid
        ? "Token is working"
        : "Token expired/invalid. Please update via POST /update-token",
    },
  }))

  .post("/create-qris", ({ body, request, set }) => {
    try {
      const qris = generateDynamicQRIS(config.qrisStatic, body.amount);
      const id = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
      const expiresAt = Date.now() + 15 * 60 * 1000;
      state.qrisStore.set(id, { data: qris, expiresAt });

      const proto =
        request.headers.get("x-forwarded-proto") ??
        new URL(request.url).protocol.replace(":", "");
      const host = request.headers.get("host") ?? `localhost:${config.port}`;

      return {
        success: true,
        data: {
          qris_url: `${proto}://${host}/qr/${id}`,
          amount: body.amount,
          expires_at: toWIB(new Date(expiresAt)),
          expires_in: "15 menit",
        },
      };
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  }, {
    // Numeric: terima number maupun string angka ("15000") seperti versi Express lama
    body: t.Object({ amount: t.Numeric({ minimum: 1 }) }),
  })

  .get("/transactions", async ({ query, request, set }) => {
    const now = Math.floor(Date.now() / 1000);
    const startTime = Number(query.startTime) || now - 3 * 24 * 3600;
    const endTime = Number(query.endTime) || now;
    const pageSize = Number(query.pageSize) || 10;
    const nextPos = query.next_position || "";
    const reqToken = getReqToken(request.headers);

    try {
      const result = await callShopeeAPI(startTime, endTime, pageSize, nextPos, reqToken);
      if (!result) {
        set.status = 500;
        return { success: false, error: "Empty response from ShopeePay API" };
      }
      if (result.code !== 0) {
        set.status = 400;
        return { success: false, error: result.msg || `API error code ${result.code}` };
      }

      const list = result.data?.list ?? [];
      const transactions = [];
      for (const t of list) {
        const trx = formatTransaction(t);
        const issuer = await resolveIssuer(t, reqToken);
        transactions.push(issuer ? { ...trx, issuer } : trx);
      }

      return {
        success: true,
        total_amount: result.data?.totalNetSales || "0",
        data: { transactions },
      };
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  }, {
    query: t.Object({
      startTime: t.Optional(t.Numeric()),
      endTime: t.Optional(t.Numeric()),
      pageSize: t.Optional(t.Numeric()),
      next_position: t.Optional(t.String()),
      api_key: t.Optional(t.String()),
    }),
  })

  .get("/transactions/all", async ({ request, set }) => {
    const now = new Date();
    const startOfMonth = new Date(
      Date.UTC(now.getFullYear(), now.getMonth(), 1) - 7 * 60 * 60 * 1000,
    );
    const startTime = Math.floor(startOfMonth.getTime() / 1000);
    const endTime = Math.floor(now.getTime() / 1000);
    const pageSize = 100;
    const reqToken = getReqToken(request.headers);

    const allTrx = [];
    let nextPos = "";

    try {
      for (;;) {
        const result = await callShopeeAPI(startTime, endTime, pageSize, nextPos, reqToken);
        if (!result) {
          set.status = 500;
          return { success: false, error: "Empty response from ShopeePay API" };
        }
        if (result.code !== 0) {
          set.status = 400;
          return { success: false, error: result.msg || `API error code ${result.code}` };
        }

        const list = result.data?.list ?? [];
        for (const t of list) {
          const trx = formatTransaction(t);
          const issuer = await resolveIssuer(t, reqToken);
          allTrx.push(issuer ? { ...trx, issuer } : trx);
        }

        if (!result.data?.next_position || list.length < pageSize) break;
        nextPos = result.data.next_position;
        await Bun.sleep(500); // jeda rate-limit antar halaman
      }

      const pad = (n: number) => String(n).padStart(2, "0");
      const toDate = (d: Date) => {
        const w = new Date(d.getTime() + 7 * 60 * 60 * 1000);
        return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}`;
      };

      return {
        success: true,
        total_amount: String(allTrx.length),
        data: {
          period: `${toDate(startOfMonth)} s/d ${toDate(now)}`,
          total_count: allTrx.length,
          transactions: allTrx,
        },
      };
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  })

  .get("/notifications", async ({ query, request, set }) => {
    const cursor = query.cursor || 0;
    const limit = Number(query.limit) || 20;
    const reqToken = getReqToken(request.headers);

    try {
      const result = await callShopeeNotificationAPI(cursor, limit, reqToken);
      if (!result || result.code) {
        set.status = 400;
        return {
          success: false,
          error: result?.msg || `Notification API error ${result?.code ?? "unknown"}`,
        };
      }

      const notifications = [];
      for (const n of result.data?.list ?? []) {
        const payment = parsePaymentNotification(n);
        notifications.push({
          id: n.actionId,
          title: n.title,
          content: n.content,
          time: toWIB(new Date(n.createTime * 1000)),
          unread: n.unreadStatus === 1,
          payment: payment
            ? { transactionId: payment.transactionId, amount: payment.amount }
            : null,
        });
      }

      return {
        success: true,
        data: {
          notifications,
          next_cursor: result.data?.cursor ?? null,
        },
      };
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  }, {
    query: t.Object({
      cursor: t.Optional(t.String()),
      limit: t.Optional(t.Numeric()),
      api_key: t.Optional(t.String()),
    }),
  })

  .post("/check-payment", async ({ body, request, set }) => {
    const { amount } = body;
    const reqToken = getReqToken(request.headers);
    const nowUnix = Math.floor(Date.now() / 1000);
    const startUnix = Number(body.startTime) || nowUnix - 30 * 60;

    logEvent(
      "INFO",
      `Cek pembayaran stateless. Nominal: Rp ${amount}, mulai: ${new Date(startUnix * 1000).toISOString()}`,
    );

    try {
      // ── Sumber 1: notifikasi partner portal (real-time, tanpa delay indexing) ──
      try {
        const notif = await callShopeeNotificationAPI(0, 30, reqToken);
        const notifList = notif.data?.list ?? [];
        const match = notifList
          .map(parsePaymentNotification)
          .find((p) => p !== null && p.amount === amount && p.createTime >= startUnix);

        if (match) {
          const transactionId = match.transactionId;

          // Anti double-claim: abaikan transaksi yang sudah pernah diklaim (24 jam)
          if (isClaimed(transactionId)) {
            logEvent("WARN", `Transaksi ${transactionId} sudah pernah diklaim, diabaikan.`);
            return { success: true, paid: false };
          }

          claim(transactionId);
          logEvent("INFO", `Pembayaran lunas via notifikasi (${transactionId}).`);

          return {
            success: true,
            paid: true,
            source: "notification",
            transaction: {
              transactionId,
              amount: match.amount,
              status: "success",
              time: toWIB(new Date(match.createTime * 1000)),
              issuer: "QRIS / ShopeePay",
            },
          };
        }
      } catch (err) {
        logEvent("WARN", `Sumber notifikasi gagal, fallback ke transaction list: ${(err as Error).message}`);
      }

      // ── Sumber 2 (fallback): get-transaction-list ─────────────────────────────
      const result = await callShopeeAPI(startUnix, nowUnix, 50, "", reqToken);
      if (!result) {
        set.status = 500;
        return { success: false, error: "Empty response from ShopeePay API" };
      }
      if (result.code !== 0) {
        set.status = 400;
        return { success: false, error: result.msg || `API error code ${result.code}` };
      }

      const list = result.data?.list ?? [];
      const match = list.find(
        (tx) =>
          tx.status === 3 &&
          parseAmount(tx.amount) === amount &&
          tx.createTime >= startUnix,
      );

      if (!match) {
        logEvent("INFO", `Nominal Rp ${amount} BELUM ditemukan.`);
        return { success: true, paid: false };
      }

      const transactionId = match.transactionId || match.displayTransactionId || "";

      // Anti double-claim: abaikan transaksi yang sudah pernah diklaim (24 jam)
      if (isClaimed(transactionId)) {
        logEvent("WARN", `Transaksi ${transactionId} sudah pernah diklaim, diabaikan.`);
        return { success: true, paid: false };
      }

      const trx = formatTransaction(match);
      const issuer = await resolveIssuer(match, reqToken);
      claim(transactionId);

      logEvent("INFO", `Pembayaran lunas via ${issuer ?? "ShopeePay/QRIS"} (${transactionId}).`);

      return {
        success: true,
        paid: true,
        transaction: {
          transactionId,
          amount: trx.amount,
          status: trx.status,
          time: trx.time,
          issuer: issuer ?? "QRIS / ShopeePay",
        },
      };
    } catch (err) {
      logEvent("ERROR", `Pengecekan gagal: ${(err as Error).message}`);
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  }, {
    body: t.Object({
      amount: t.Numeric({ minimum: 1 }),
      startTime: t.Optional(t.Numeric()),
    }),
  })

  .get("/api/logs", () => ({ success: true, data: { logs: getLogs() } }))

  // ── Payment Link (kartu kredit, VA, ShopeePay) ─────────────────────────────

  .post("/create-payment-link", async ({ body, request, set }) => {
    const reqToken = getReqToken(request.headers);
    const storeHeader = request.headers.get("x-store-id") ?? undefined;

    // Toleran terhadap form-data / form-urlencoded (nilai berupa string).
    const amount = asNumber(body.amount);
    if (amount === undefined || amount < 1) {
      set.status = 400;
      return { success: false, error: "amount wajib diisi dan lebih besar dari 0" };
    }

    const directCard = asBool(body.direct_card) ?? false;

    try {
      const storeId = await resolveStoreId(storeHeader ?? config.storeId, reqToken);
      const link = await createPaymentLink({
        linkName: body.link_name,
        description: body.description,
        amount,
        validityPeriod: asNumber(body.validity_period),
        linkType: asNumber(body.link_type) ?? DEFAULT_LINK_TYPE,
        maxPayments: asNumber(body.max_payments),
        storeId,
        token: reqToken,
      });

      logEvent("INFO", `Payment Link dibuat: ${link.linkSn} (Rp ${link.amount})`);

      const proto =
        request.headers.get("x-forwarded-proto") ??
        new URL(request.url).protocol.replace(":", "");
      const host = request.headers.get("host") ?? `localhost:${config.port}`;

      // Opsional: URL kartu. `stableCardUrl` selalu bisa dibuka ulang;
      // `cardCheckoutUrl` hanya sekali pakai (order terkunci setelah dibuka).
      let cardCheckoutUrl: string | undefined;
      const stableCardUrl = `${proto}://${host}/pay/${link.linkSn}`;
      let cardError: string | undefined;
      if (directCard) {
        try {
          const deepLink = await createCheckoutDeepLink(link.linkSn, {
            channelId: CARD_CHANNEL_ID,
            customerName: body.customer_name || link.linkName,
          });
          cardCheckoutUrl = deepLink.checkoutUrl;
        } catch (err) {
          cardError = (err as Error).message;
          logEvent("WARN", `Deep-link kartu ${link.linkSn} gagal: ${cardError}`);
        }
      }

      return {
        success: true,
        data: {
          link_sn: link.linkSn,
          link_url: link.linkUrl,
          /** Selalu bisa dibuka ulang — pakai ini di aplikasi toko. */
          card_checkout_stable_url: stableCardUrl,
          /** Hanya sekali pakai: order terkunci setelah pertama dibuka. */
          ...(cardCheckoutUrl ? { card_checkout_url: cardCheckoutUrl } : {}),
          ...(cardError ? { card_checkout_error: cardError } : {}),
          link_name: link.linkName,
          amount: link.amount,
          store_id: storeId,
          expires_at: toWIB(new Date(link.expiresAt * 1000)),
        },
      };
    } catch (err) {
      set.status = 500;
      logEvent("ERROR", `Gagal membuat Payment Link: ${(err as Error).message}`);
      return { success: false, error: (err as Error).message };
    }
  }, {
    // Tipe sengaja longgar (Numeric/String/Boolean menerima string angka/boolean
    // dari form-data Postman maupun JSON native). Validasi nyata ada di handler.
    body: t.Object({
      amount: t.Any(),
      link_name: t.Optional(t.String()),
      description: t.Optional(t.String()),
      validity_period: t.Optional(t.Any()),
      link_type: t.Optional(t.Any()),
      max_payments: t.Optional(t.Any()),
      /** Jika true, sertakan card_checkout_url yang langsung membuka form kartu. */
      direct_card: t.Optional(t.Any()),
      customer_name: t.Optional(t.String()),
    }),
  })

  /**
   * Buat URL yang langsung membuka form pembayaran sebuah channel
   * (saat ini didukung: kartu kredit/debit).
   */
  .post("/payment-link/:linkSn/checkout-url", async ({ params, body, set }) => {
    const requested = body.channel;
    const channel =
      requested === "va"
        ? VA_CHANNEL_ID
        : body.channel_id
          ? Number(body.channel_id)
          : CARD_CHANNEL_ID;

    // VA butuh pemilihan bank (SeaBank/BNI/BRI/dll) sebelum halaman pembayaran
    // bisa dibentuk, jadi belum didukung untuk deep-link.
    if (channel === VA_CHANNEL_ID) {
      set.status = 400;
      return {
        success: false,
        error:
          "Deep-link untuk VA belum didukung: pelanggan harus memilih bank lebih dulu. " +
          "Gunakan link_url biasa, atau minta channel card.",
      };
    }

    try {
      const deepLink = await createCheckoutDeepLink(params.linkSn, {
        channelId: channel,
        customerName: body.customer_name ?? "Pelanggan",
      });

      logEvent(
        "INFO",
        `Deep-link checkout dibuat untuk ${params.linkSn} (channel ${channel}).`,
      );

      return {
        success: true,
        data: {
          link_sn: params.linkSn,
          channel_id: deepLink.channelId,
          checkout_url: deepLink.checkoutUrl,
          order_sn: deepLink.orderSn ?? null,
        },
      };
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  }, {
    body: t.Object({
      channel: t.Optional(t.String()),
      channel_id: t.Optional(t.Numeric()),
      customer_name: t.Optional(t.String()),
    }),
  })

  .get("/payment-link/:linkSn", async ({ params, request, set }) => {
    const reqToken = getReqToken(request.headers);
    const storeHeader = request.headers.get("x-store-id") ?? undefined;

    try {
      const storeId = await resolveStoreId(storeHeader ?? config.storeId, reqToken);
      const detail = await getPaymentLinkDetail(params.linkSn, storeId, reqToken);
      const linkState = await fetchLinkState(params.linkSn);

      return {
        success: true,
        data: {
          link_sn: detail.linkSn,
          link_name: detail.linkName,
          link_url: detail.linkUrl,
          amount: detail.amount,
          link_status: detail.statusText,
          payment_state: linkState.state,
          transaction_sn: linkState.transactionSn ?? null,
          expires_at: detail.expiresAt
            ? toWIB(new Date(detail.expiresAt * 1000))
            : null,
        },
      };
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  })

  .post("/payment-link/:linkSn/deactivate", async ({ params, request, set }) => {
    const reqToken = getReqToken(request.headers);
    const storeHeader = request.headers.get("x-store-id") ?? undefined;

    try {
      const storeId = await resolveStoreId(storeHeader ?? config.storeId, reqToken);
      await deactivatePaymentLink(params.linkSn, storeId, reqToken);
      logEvent("INFO", `Payment Link ${params.linkSn} dinonaktifkan.`);
      return { success: true, data: { link_sn: params.linkSn, link_status: "inactive" } };
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  })

  /**
   * Cek status pembayaran sebuah Payment Link — jalur utama untuk pembayaran
   * kartu kredit, yang tidak selalu tertangkap oleh pencocokan nominal di
   * /check-payment (nominal bisa berbeda karena biaya/installment).
   */
  .post("/check-payment-link", async ({ body, request, set }) => {
    const { link_sn } = body;
    const reqToken = getReqToken(request.headers);
    const storeHeader = request.headers.get("x-store-id") ?? undefined;

    try {
      const current = await fetchLinkState(link_sn);

      if (current.state === "active") {
        // Link multi-use tetap "aktif" setelah dibayar selama kuotanya tersisa,
        // sehingga halaman checkout tidak bisa dipakai sebagai penanda lunas.
        // Untuk kasus itu, korelasikan lewat transaction list (payment_link_sn).
        const fallback = await findPaidTransactionForLink(link_sn, reqToken, storeHeader);
        if (!fallback) {
          return {
            success: true,
            paid: false,
            payment_state: "active",
            link_sn,
            expires_at: current.expiresAt ? toWIB(new Date(current.expiresAt * 1000)) : null,
          };
        }
        return finalizeLinkPayment(link_sn, fallback, set);
      }

      if (current.state === "inactive") {
        return { success: true, paid: false, payment_state: "inactive", link_sn };
      }

      // state === "paid": ambil detail transaksinya untuk keperluan klaim.
      const detail = current.transactionSn
        ? await fetchResultPage(link_sn, current.transactionSn)
        : null;

      if (!detail || detail.status !== "success") {
        return {
          success: true,
          paid: false,
          payment_state: detail?.status ?? "pending",
          link_sn,
          transaction_sn: current.transactionSn ?? null,
        };
      }

      return finalizeLinkPayment(link_sn, detail, set);
    } catch (err) {
      set.status = 500;
      logEvent("ERROR", `Cek Payment Link gagal: ${(err as Error).message}`);
      return { success: false, error: (err as Error).message };
    }
  }, {
    body: t.Object({ link_sn: t.String({ minLength: 1 }) }),
  });

// ── App utama (tanpa listen, agar bisa dipakai di test) ──────────────────────
export const app = new Elysia()
  .use(cors({ origin: true, credentials: true }))

  // Normalisasi error validasi TypeBox agar kontrak respon konsisten
  .onError(({ code, error, set }) => {
    if (code === "VALIDATION") {
      set.status = 400;
      let message = "Invalid request parameters";
      try {
        message = JSON.parse(error.message).summary ?? message;
      } catch {}
      return { success: false, error: message };
    }
  })

  .get("/", () => "Shoppe API Running")

  .get("/api/health", () => ({
    success: true,
    message: "ShopeePay API Service is running",
    timestamp: new Date().toISOString(),
  }))

  // Publik: render gambar QR langsung di server (untuk ditampilkan ke pelanggan)
  .get("/qr/:id", async ({ params, set }) => {
    const entry = state.qrisStore.get(params.id);
    if (!entry) {
      set.status = 404;
      return "QR not found";
    }
    if (Date.now() > entry.expiresAt) {
      state.qrisStore.delete(params.id);
      set.status = 410;
      return "QR expired";
    }
    try {
      const png = await QRCode.toBuffer(entry.data, { width: 300, margin: 2 });
      set.headers["Content-Type"] = "image/png";
      set.headers["Cache-Control"] = "no-store";
      return new Uint8Array(png);
    } catch (err) {
      set.status = 500;
      return { success: false, error: (err as Error).message };
    }
  })

  /**
   * URL stabil untuk pelanggan: setiap kali dibuka, gateway membuat `cws_url`
   * BARU lalu me-redirect ke form kartu.
   *
   * Ini menghindari masalah `cws_url` dari /checkout-url yang bersifat sekali
   * pakai — kalau pelanggan me-refresh atau membuka ulang, ShopeePay
   * menampilkan "Pembayaranmu sedang diproses" karena order lamanya terkunci.
   *
   * Pasang URL ini di aplikasi toko (bukan card_checkout_url mentah).
   */
  .get("/pay/:linkSn", async ({ params, query, request, set }) => {
    const linkSn = params.linkSn;
    const customerName =
      typeof query.nama === "string" && query.nama.trim()
        ? query.nama.trim().slice(0, 100)
        : "Pelanggan";

    try {
      // Pakai ulang cws_url yang masih hidup: membuka halaman barusan (refresh)
      // tidak boleh membuat order baru — order yang menumpuk sebagai "pending"
      // membuat ShopeePay menolak menampilkan form kartu.
      const cached = state.checkoutUrlCache.get(linkSn);
      if (cached && Date.now() < cached.expiresAt) {
        logEvent("INFO", `Redirect kartu (cache) untuk ${linkSn}.`);
        return new Response(null, {
          status: 302,
          headers: { Location: cached.url, "Cache-Control": "no-store" },
        });
      }

      const deepLink = await createCheckoutDeepLink(linkSn, {
        channelId: CARD_CHANNEL_ID,
        customerName,
      });

      // 10 menit: cukup untuk pelanggan menyelesaikan form, jauh di bawah
      // masa berlaku order ShopeePay sendiri.
      state.checkoutUrlCache.set(linkSn, {
        url: deepLink.checkoutUrl,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });

      logEvent("INFO", `Redirect kartu dibuat untuk ${linkSn}.`);
      return new Response(null, {
        status: 302,
        headers: { Location: deepLink.checkoutUrl, "Cache-Control": "no-store" },
      });
    } catch (err) {
      const message = (err as Error).message;
      set.status = 400;
      set.headers["Content-Type"] = "text/html; charset=utf-8";
      const safe = message.replace(/[<>&]/g, (c) =>
        ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c] as string,
      );
      // Halaman ramah, bukan JSON mentah, karena ini dibuka di browser.
      return `<!doctype html><meta charset="utf-8"><title>Pembayaran tidak tersedia</title>
<body style="font-family:system-ui,sans-serif;max-width:420px;margin:80px auto;text-align:center">
<h2>Pembayaran tidak tersedia</h2>
<p style="color:#666">${safe}</p>
<p><a href="https://shopeepay.co.id/checkout/${encodeURIComponent(linkSn)}">Buka halaman pembayaran</a></p>
</body>`;
    }
  }, {
    query: t.Object({ nama: t.Optional(t.String()) }),
  })

  .use(protectedRoutes);
