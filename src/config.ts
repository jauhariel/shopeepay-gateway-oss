export const config = {
  port: Number(Bun.env.PORT ?? 4000),
  apiKey: Bun.env.API_KEY ?? "",
  telegramBotToken: Bun.env.TELEGRAM_BOT_TOKEN ?? "",
  telegramChatId: Bun.env.TELEGRAM_CHAT_ID ?? "",
  qrisStatic: Bun.env.QRIS_STATIC ?? "",
  /** Store id untuk Payment Link; kosong = pakai store pertama milik token. */
  storeId: Bun.env.SHOPEE_STORE_ID ?? "",
} as const;

/** Mutable runtime state (100% stateless — semua disimpan di RAM). */
export const state = {
  shopeeToken: Bun.env.SHOPEE_TOKEN ?? "",
  tokenValid: true,
  tokenNotifSent: false,
  /** id -> { data, expiresAt } untuk QRIS dinamis yang sudah dibuat */
  qrisStore: new Map<string, { data: string; expiresAt: number }>(),
  /** token -> daftar store (cache 10 menit, hindari request berulang) */
  storeListCache: new Map<string, { stores: Array<{ storeId: number; storeName: string }>; at: number }>(),
  /**
   * link_sn -> { url, expiresAt } untuk cws_url yang sudah dibuat.
   * Mencegah pembuatan order baru setiap kali pelanggan refresh (order menumpuk
   * sebagai 'pending' dan bisa membuat halaman kartu terblokir).
   */
  checkoutUrlCache: new Map<string, { url: string; expiresAt: number }>(),
};

// Bersihkan cache cws_url kedaluwarsa (order ShopeePay sendiri ~15-30 menit)
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of state.checkoutUrlCache) {
    if (now > entry.expiresAt) state.checkoutUrlCache.delete(key);
  }
}, 60 * 1000).unref();

// Bersihkan QRIS kedaluwarsa tiap menit agar Map tidak membengkak
setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of state.qrisStore) {
    if (now > entry.expiresAt) state.qrisStore.delete(id);
  }
}, 60 * 1000).unref();
