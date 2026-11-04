import { state } from "../config";
import { callShopeeAPI, callShopeeDetailAPI, randomUA } from "./shopee";

// API partner portal untuk membuat & mengelola Payment Link (dipakai halaman
// /payment-link/*). Butuh token "B:" yang sama dengan endpoint merchant.
const PL_BASE = "https://shopeepay.shopee.co.id/acquiring/v1/partner_web/payment-link";
// Gateway publik halaman checkout; tidak butuh token merchant.
const CHECKOUT_BASE = "https://api.gw.shopeepay.co.id/acquiring/v1/payment-link";

// Nominal di API Payment Link memakai satuan 1/100.000 rupiah (Rp1.001 -> 100100000).
export const AMOUNT_FACTOR = 100_000;

const MAX_AMOUNT_IDR = 99_999_999;
const MIN_VALIDITY_SEC = 60;
const MAX_VALIDITY_SEC = 30 * 24 * 3600;

/** Link type: 1 = sekali pakai, 2 = berkali-kali. */
export const LINK_TYPE_SINGLE = 1;
export const LINK_TYPE_MULTI = 2;
/** Default sekali pakai agar link otomatis berhenti setelah dibayar. */
export const DEFAULT_LINK_TYPE = LINK_TYPE_SINGLE;

/** status Payment Link: 1 = aktif, 2 = tidak aktif (kedaluwarsa / sudah dibayar / dimatikan). */
export const LINK_STATUS_ACTIVE = 1;

/** transaction_status_display pada result page. */
const TX_STATUS = { 1: "success", 2: "pending", 3: "failed" } as const;

export interface PaymentLinkError extends Error {
  code?: number;
}

function plHeaders(token: string, storeId?: number): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Origin: "https://partner.shopee.co.id",
    Referer: "https://partner.shopee.co.id/",
    "User-Agent": randomUA(),
    "X-TOB-TOKEN": token,
    ...(storeId ? { "X-Store-Id": String(storeId) } : {}),
  };
}

async function postJson<T>(url: string, payload: unknown, headers: Record<string, string>): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  return (await res.json()) as T;
}

function toApiError(code: number | undefined, msg: string | undefined): PaymentLinkError {
  const err = new Error(msg || `Payment Link API error ${code ?? "unknown"}`) as PaymentLinkError;
  err.code = code;
  return err;
}

/** Rupiah -> satuan API (×100.000). */
export function toApiAmount(rupiah: number): number {
  return Math.round(rupiah * AMOUNT_FACTOR);
}

/** Satuan API -> rupiah. */
export function fromApiAmount(apiAmount: number | undefined): number {
  return Math.round((apiAmount ?? 0) / AMOUNT_FACTOR);
}

/** Nama link hanya boleh [A-Za-z0-9 _#-], panjang 3–100 karakter. */
export function sanitizeLinkName(raw: string | undefined, fallbackSeed: number): string {
  const cleaned = (raw ?? "")
    .replace(/[^A-Za-z0-9 _#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  if (cleaned.length >= 3) return cleaned;
  return `Order ${fallbackSeed}`.slice(0, 100);
}

/** Deskripsi opsional: 3–250 karakter, kosong berarti tidak dikirim. */
function normalizeDescription(raw: string | undefined): string | undefined {
  const cleaned = (raw ?? "").trim().slice(0, 250);
  return cleaned.length >= 3 ? cleaned : undefined;
}

export interface StoreInfo {
  storeId: number;
  storeName: string;
}

interface StoreListResponse {
  code: number;
  msg?: string;
  data?: {
    stores?: Array<{ store_id: number; store_name: string; merchant_id: number }>;
  };
}

/**
 * Daftar store milik merchant pemilik token. Bisa dipanggil tanpa X-Store-Id.
 * Hasilnya di-cache per token agar tidak menambah request di setiap panggilan.
 */
export async function listStores(token: string = state.shopeeToken): Promise<StoreInfo[]> {
  const cached = state.storeListCache.get(token);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.stores;

  const result = await postJson<StoreListResponse>(
    `${PL_BASE}/get-merchant-store-list`,
    { data: {} },
    plHeaders(token),
  );
  if (!result || result.code !== 0) {
    throw toApiError(result?.code, result?.msg);
  }

  const stores = (result.data?.stores ?? []).map((s) => ({
    storeId: s.store_id,
    storeName: s.store_name,
  }));
  state.storeListCache.set(token, { stores, at: Date.now() });
  return stores;
}

/**
 * Tentukan X-Store-Id yang dipakai: override eksplisit (header/env) atau
 * store pertama milik token.
 */
export async function resolveStoreId(
  explicit: string | number | undefined,
  token: string = state.shopeeToken,
): Promise<number> {
  if (explicit !== undefined && explicit !== "") {
    const id = Number(explicit);
    if (Number.isInteger(id) && id > 0) return id;
    throw new Error("store_id tidak valid");
  }
  const stores = await listStores(token);
  const first = stores[0];
  if (!first) throw new Error("Tidak ada store pada akun merchant ini");
  return first.storeId;
}

interface CreateResponse {
  code: number;
  msg?: string;
  data?: {
    payment_link?: string;
    link_name?: string;
    link_expire_time?: number;
    amount?: number;
  };
}

export interface CreatePaymentLinkInput {
  linkName?: string;
  description?: string;
  /** Nominal dalam rupiah. */
  amount: number;
  /** Detik. Default 15 menit. */
  validityPeriod?: number;
  /** 1 = sekali pakai (default), 2 = berkali-kali. */
  linkType?: number;
  maxPayments?: number;
  storeId: number;
  token: string;
}

export interface CreatedPaymentLink {
  linkSn: string;
  linkUrl: string;
  linkName: string;
  amount: number;
  expiresAt: number;
}

/** Ambil link_sn (SN di akhir URL checkout) dari payment_link_url. */
export function parseLinkSn(url: string | undefined): string {
  const match = (url ?? "").match(/\/checkout\/([A-Za-z0-9]+)/);
  return match?.[1] ?? "";
}

export async function createPaymentLink(input: CreatePaymentLinkInput): Promise<CreatedPaymentLink> {
  const linkType =
    input.linkType === LINK_TYPE_MULTI || input.linkType === LINK_TYPE_SINGLE
      ? input.linkType
      : DEFAULT_LINK_TYPE;
  const validityPeriod = Math.min(
    Math.max(Math.floor(input.validityPeriod ?? 15 * 60), MIN_VALIDITY_SEC),
    MAX_VALIDITY_SEC,
  );

  if (!Number.isFinite(input.amount) || input.amount < 1) {
    throw new Error("amount harus lebih besar dari 0");
  }
  if (input.amount > MAX_AMOUNT_IDR) {
    throw new Error(`amount maksimal Rp${MAX_AMOUNT_IDR}`);
  }

  const body = {
    data: {
      link_name: sanitizeLinkName(input.linkName, Date.now()),
      amount: toApiAmount(input.amount),
      description: normalizeDescription(input.description),
      link_type: linkType,
      validity_period: validityPeriod,
      link_max_num_of_payments:
        linkType === LINK_TYPE_SINGLE ? 1 : Math.min(Math.max(input.maxPayments ?? 2, 2), 200),
      // customer_name wajib true di API (validasi portal), field lain opsional.
      required_customer_data: { customer_name: true },
    },
  };

  const result = await postJson<CreateResponse>(
    `${PL_BASE}/create`,
    body,
    plHeaders(input.token, input.storeId),
  );
  if (!result || result.code !== 0) {
    throw toApiError(result?.code, result?.msg);
  }

  const linkUrl = result.data?.payment_link ?? "";
  const linkSn = parseLinkSn(linkUrl);
  if (!linkSn) throw new Error("Payment Link dibuat tetapi link_sn tidak ditemukan");

  return {
    linkSn,
    linkUrl,
    linkName: result.data?.link_name ?? body.data.link_name,
    amount: fromApiAmount(result.data?.amount),
    expiresAt: result.data?.link_expire_time ?? Math.floor(Date.now() / 1000) + validityPeriod,
  };
}

interface DetailResponse {
  code: number;
  msg?: string;
  data?: {
    link_name?: string;
    amount?: number;
    link_type?: number;
    validity_period?: number;
    status?: number;
    link_expire_time?: number;
    link_create_time?: number;
    link_max_num_of_payments?: number;
    payment_link_url?: string;
  };
}

export interface PaymentLinkDetail {
  linkSn: string;
  linkName?: string;
  amount: number;
  status: number;
  statusText: "active" | "inactive";
  linkType?: number;
  expiresAt?: number;
  createdAt?: number;
  linkUrl?: string;
}

export async function getPaymentLinkDetail(
  linkSn: string,
  storeId: number,
  token: string,
): Promise<PaymentLinkDetail> {
  const result = await postJson<DetailResponse>(
    `${PL_BASE}/get-detail`,
    { data: { link_sn: linkSn } },
    plHeaders(token, storeId),
  );
  if (!result || result.code !== 0) {
    throw toApiError(result?.code, result?.msg);
  }

  const d = result.data ?? {};
  return {
    linkSn,
    linkName: d.link_name,
    amount: fromApiAmount(d.amount),
    status: d.status ?? 0,
    statusText: d.status === LINK_STATUS_ACTIVE ? "active" : "inactive",
    linkType: d.link_type,
    expiresAt: d.link_expire_time,
    createdAt: d.link_create_time,
    linkUrl: d.payment_link_url,
  };
}

export async function deactivatePaymentLink(
  linkSn: string,
  storeId: number,
  token: string,
): Promise<void> {
  const result = await postJson<{ code: number; msg?: string }>(
    `${PL_BASE}/deactivate`,
    { data: { link_sn: linkSn } },
    plHeaders(token, storeId),
  );
  if (!result || result.code !== 0) {
    throw toApiError(result?.code, result?.msg);
  }
}

// ── Status publik (tanpa token) ──────────────────────────────────────────────

const publicHeaders = (): Record<string, string> => ({
  "Content-Type": "application/json",
  Origin: "https://shopeepay.co.id",
  Referer: "https://shopeepay.co.id/",
  "User-Agent": randomUA(),
});

/**
 * channel_id adalah konstanta GLOBAL milik ShopeePay (tertanam di bundle
 * frontend mereka), bukan nilai per-merchant: 8002050 = kartu kredit/debit
 * (NICEPAY_CC), 8003600 = transfer bank/VA (SIPP_VA). Karena itu aman
 * di-hardcode dan sama untuk semua merchant.
 */
export const CARD_CHANNEL_ID = 8002050;
/** channel_id transfer bank (Virtual Account). */
export const VA_CHANNEL_ID = 8003600;

interface CheckoutChannel {
  channel_id: number;
  name?: string;
  enabled?: boolean;
  channel_data?: string;
}

interface LandingPageResponse {
  code: number;
  msg?: string;
  data?: {
    result_page_info?: { should_redirect?: boolean; transaction_sn?: string };
    guest_checkout_channels?: CheckoutChannel[];
    cws_channels?: Array<{
      channel_id: number;
      channel_display_name?: string;
      is_channel_available?: boolean;
      channel_data?: string;
      channel_item_data?: string;
    }>;
    link_info?: { expiry_time?: number };
  };
}

/**
 * Kondisi link menurut halaman checkout: lunas, menunggu bayar, atau tidak aktif.
 * code 300240 = "payment link is no longer accepting any payments".
 */
export type LinkState = "paid" | "active" | "inactive";

export async function fetchLinkState(
  linkSn: string,
): Promise<{ state: LinkState; transactionSn?: string; expiresAt?: number }> {
  const result = await postJson<LandingPageResponse>(
    `${CHECKOUT_BASE}/landing-page/get`,
    { data: { link_sn: linkSn } },
    publicHeaders(),
  );

  if (result?.code === 0) {
    const info = result.data?.result_page_info;
    if (info?.should_redirect && info.transaction_sn) {
      return { state: "paid", transactionSn: info.transaction_sn };
    }
    return { state: "active", expiresAt: result.data?.link_info?.expiry_time };
  }

  if (result?.code === 300240) return { state: "inactive" };
  throw toApiError(result?.code, result?.msg);
}

/** Sama seperti fetchLinkState, tapi sekaligus mengembalikan daftar channel. */
export async function fetchLandingPage(linkSn: string): Promise<{
  state: LinkState;
  transactionSn?: string;
  expiresAt?: number;
  channels: CheckoutChannel[];
  cwsChannels: NonNullable<LandingPageResponse["data"]>["cws_channels"];
}> {
  const result = await postJson<LandingPageResponse>(
    `${CHECKOUT_BASE}/landing-page/get`,
    { data: { link_sn: linkSn } },
    publicHeaders(),
  );

  if (result?.code === 0) {
    const info = result.data?.result_page_info;
    const channels = result.data?.guest_checkout_channels ?? [];
    if (info?.should_redirect && info.transaction_sn) {
      return { state: "paid", transactionSn: info.transaction_sn, channels, cwsChannels: [] };
    }
    return {
      state: "active",
      expiresAt: result.data?.link_info?.expiry_time,
      channels,
      cwsChannels: result.data?.cws_channels ?? [],
    };
  }

  if (result?.code === 300240) {
    return { state: "inactive", channels: [], cwsChannels: [] };
  }
  throw toApiError(result?.code, result?.msg);
}

// ── Deep-link ke halaman metode pembayaran tertentu ──────────────────────────

interface MakePaymentResponse {
  code: number;
  msg?: string;
  data?: {
    /** URL yang langsung membuka halaman pembayaran channel terpilih. */
    cws_url?: string;
    order_info?: {
      order_sn?: string;
      order_key?: string;
      medium_index?: string;
    };
  };
}

export interface CheckoutDeepLink {
  channelId: number;
  /** URL yang langsung membuka form pembayaran (kartu/VA), tanpa memilih metode. */
  checkoutUrl: string;
  orderSn?: string;
  mediumIndex?: string;
}

/**
 * Buat URL yang langsung membuka form pembayaran sebuah channel, melewati
 * halaman pemilihan metode.
 *
 * Alurnya meniru halaman checkout: `landing-page/get` menyediakan
 * `channel_data` terenkripsi untuk channel tujuan, lalu `make-payment`
 * menukarnya menjadi `cws_url`. `customer_name` wajib diisi, dan pemanggilan
 * ini membuat order (belum dibayar) di sisi ShopeePay.
 */
export async function createCheckoutDeepLink(
  linkSn: string,
  options: { channelId?: number; customerName: string },
): Promise<CheckoutDeepLink> {
  const channelId = options.channelId ?? CARD_CHANNEL_ID;
  const landing = await fetchLandingPage(linkSn);

  if (landing.state === "paid") {
    throw new Error("payment link sudah dibayar");
  }
  if (landing.state === "inactive") {
    throw new Error("payment link sudah tidak aktif");
  }

  // channel_data tersedia di daftar guest (channel_data) atau cws_channels.
  const guest = landing.channels.find((c) => c.channel_id === channelId);
  const cws = (landing.cwsChannels ?? []).find((c) => c.channel_id === channelId);

  if (!guest?.channel_data && !cws?.channel_data) {
    throw new Error(`channel ${channelId} tidak tersedia untuk link ini`);
  }

  const payload = {
    data: {
      link_sn: linkSn,
      channel_data: guest?.channel_data ?? cws?.channel_data,
      channel_item_data: cws?.channel_item_data ?? "",
      customer_info: { customer_name: options.customerName },
    },
    meta: {
      os: 3,
      language: "id",
      source: "web",
      arch: 3,
      client_type: 2,
      domain: "shopeepay",
    },
  };

  const result = await postJson<MakePaymentResponse>(
    `${CHECKOUT_BASE}/make-payment`,
    payload,
    publicHeaders(),
  );

  if (!result || result.code !== 0) {
    throw toApiError(result?.code, result?.msg);
  }

  const checkoutUrl = result.data?.cws_url;
  if (!checkoutUrl) throw new Error("make-payment tidak mengembalikan cws_url");

  return {
    channelId,
    checkoutUrl,
    orderSn: result.data?.order_info?.order_sn,
    mediumIndex: result.data?.order_info?.medium_index,
  };
}

interface ResultPageResponse {
  code: number;
  msg?: string;
  data?: {
    transaction_detail?: {
      total_amount?: number;
      paid_amount?: number;
      payment_method?: string;
      transaction_id?: string;
      reference_id?: string;
      completed_time?: number;
      transaction_status_display?: number;
      is_created_via_payment_link?: boolean;
      merchant_info?: { store_name?: string; issuer_name?: string };
    };
  };
}

export interface ResultPageTransaction {
  transactionSn: string;
  referenceId?: string;
  amount: number;
  paidAmount: number;
  status: string;
  paymentMethod?: string;
  issuer?: string;
  storeName?: string;
  completedTime?: number;
  viaPaymentLink: boolean;
}

/** Detail transaksi di balik sebuah link (butuh transaction_sn dari fetchLinkState). */
export async function fetchResultPage(
  linkSn: string,
  transactionSn: string,
): Promise<ResultPageTransaction | null> {
  const result = await postJson<ResultPageResponse>(
    `${CHECKOUT_BASE}/result-page/get`,
    { data: { link_sn: linkSn, transaction_sn: transactionSn } },
    publicHeaders(),
  );
  if (!result || result.code !== 0) return null;

  const d = result.data?.transaction_detail;
  if (!d) return null;

  return {
    transactionSn: d.transaction_id ?? transactionSn,
    referenceId: d.reference_id,
    amount: fromApiAmount(d.total_amount),
    paidAmount: fromApiAmount(d.paid_amount),
    status: TX_STATUS[d.transaction_status_display as 1 | 2 | 3] ?? `unknown_${d.transaction_status_display}`,
    paymentMethod: d.payment_method,
    issuer: d.merchant_info?.issuer_name,
    storeName: d.merchant_info?.store_name,
    completedTime: d.completed_time,
    viaPaymentLink: d.is_created_via_payment_link === true,
  };
}

/**
 * Cari transaksi Payment Link lewat transaction list.
 *
 * Diperlukan untuk link multi-use: selama masih ada kuota, link tetap "aktif"
 * sehingga halaman checkout tidak pernah menandainya sebagai sudah dibayar.
 * Satu-satunya penanda yang andal adalah field `payment_link_sn` pada detail
 * transaksi, jadi kandidat disaring dulu berdasarkan nominal dan waktu.
 */
export async function findPaymentLinkTransaction(
  linkSn: string,
  options: {
    token: string;
    /** Batas bawah waktu transaksi (epoch detik). */
    startTime: number;
    /** Nominal link dalam rupiah, untuk menyaring kandidat. */
    amount?: number;
    /** Jumlah transaksi terbaru yang diperiksa detailnya. */
    maxCandidates?: number;
  },
): Promise<ResultPageTransaction | null> {
  const nowSec = Math.floor(Date.now() / 1000);
  const result = await callShopeeAPI(
    options.startTime,
    nowSec,
    50,
    "",
    options.token,
  );
  if (!result || result.code !== 0) return null;

  const candidates = (result.data?.list ?? [])
    .filter((tx) => tx.status === 3 && tx.createTime >= options.startTime)
    .sort((a, b) => b.createTime - a.createTime)
    .slice(0, options.maxCandidates ?? 20);

  for (const candidate of candidates) {
    const orderSn = candidate.displayTransactionId || candidate.transactionId;
    let detail;
    try {
      detail = await callShopeeDetailAPI(orderSn, options.token);
    } catch {
      continue;
    }
    if (detail?.code !== 0 || !detail.data) continue;
    if (detail.data.payment_link_sn !== linkSn) continue;

    const d = detail.data;
    return {
      transactionSn: d.transaction_sn || orderSn,
      referenceId: d.external_reference_id,
      amount: fromApiAmount(d.amount),
      paidAmount: fromApiAmount(d.amount),
      status: d.status === 3 ? "success" : `status_${d.status}`,
      paymentMethod: d.extinfo?.payment_channel_setting?.payment_method_name,
      issuer: d.issuer,
      completedTime: d.update_time ?? d.create_time,
      viaPaymentLink: true,
    };
  }

  return null;
}
