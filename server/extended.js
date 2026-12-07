import { addDays, nyDate } from '../shared/dates.js';
import { cnbc, number, quotesOf, quoteUrl, time } from './cnbc.js';
import { MarketError, normalizeSymbol } from './market.js';
import { getYahooQuotes } from './yahoo-quote.js';

const TTL = 30_000;
/** Servis uzun süre cevap vermezse eski fiyat, borsa açıldıktan sonra ekranda kalmasın. */
const MAX_AGE = 5 * 60_000;
const BATCH = 60;
const YAHOO_BATCH = 50;
/** Seans sürerken SPY her saniye işlem görür; bundan eski bir işlem, durum ne derse desin seansın bittiğini gösterir. */
const QUIET = 15 * 60_000;
/** Borsanın açık olup olmadığı ve son seansın günü, en çok işlem gören bu fondan okunur. */
const REF = 'SPY';

const nyParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Anın New York'taki günü, haftanın günü (0 pazar) ve gece yarısından beri geçen dakika. */
export function nyClock(ms) {
  const p = Object.fromEntries(nyParts.formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: nyDate(ms), weekday: WEEKDAYS[p.weekday], minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/**
 * ABD borsalarının 23/5 takvimi (New York saati): gündüz seansı 04:00-20:00 (normal seans
 * 09:30-16:00), gece seansı 21:00-04:00. 20:00-21:00 arası ve cuma 20:00'den pazar 21:00'e
 * kadar kapalıdır. Tatilleri bilmez; onları işlem olup olmamasına bakarak Extended ayırır.
 */
export function clockSession(ms) {
  const { weekday, minutes } = nyClock(ms);
  if (weekday === 6) return 'closed';
  if (weekday === 0) return minutes >= 21 * 60 ? 'night' : 'closed';
  if (minutes < 4 * 60) return 'night';
  if (minutes < 9 * 60 + 30) return 'pre';
  if (minutes < 16 * 60) return 'regular';
  if (minutes < 20 * 60) return 'post';
  if (minutes < 21 * 60) return 'closed';
  return weekday === 5 ? 'closed' : 'night';
}

const weekend = (date) => [0, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay());

/** Anın ait olduğu işlem günü: gece seansı ertesi iş gününün ilk saatleridir. */
export function tradingDayOf(ms) {
  const { date, minutes } = nyClock(ms);
  if (minutes < 20 * 60 && !weekend(date)) return date;
  let day = addDays(date, 1);
  while (weekend(day)) day = addDays(day, 1);
  return day;
}

/**
 * Normal seans dışında borsa açıkken gösterilecek değer. reg: { value, prev, date, at } normal
 * seansın son hâli; trade: o andan sonraki son işlem; day: şu anki işlem günü. Aynı günün
 * kapanış sonrasında değişim yine önceki kapanışa göredir; yeni işlem gününde (gece seansı,
 * açılış öncesi) son normal seans kapanışı önceki kapanış olur.
 */
export function liveValue(reg, trade, day) {
  if (!day || !(reg.value > 0) || day < reg.date) return reg;
  const traded = trade?.price > 0 && trade.at > (reg.at ?? 0);
  if (day === reg.date) return traded ? { ...reg, value: trade.price } : reg;
  return { ...reg, value: traded ? trade.price : reg.value, prev: reg.value, date: day };
}

/** Endekslerin kendisi seans dışında hesaplanmaz; onu izleyen fonun hareketi endekse uygulanır. */
const INDEX_FUND = {
  'cnbc:.SPX': 'SPY', 'yahoo:^GSPC': 'SPY', 'cnbc:.NDX': 'QQQ', 'yahoo:^NDX': 'QQQ', 'cnbc:.IXIC': 'QQQ', 'yahoo:^IXIC': 'QQQ',
  'cnbc:.DJI': 'DIA', 'yahoo:^DJI': 'DIA', 'cnbc:.RUT': 'IWM', 'yahoo:^RUT': 'IWM', 'cnbc:.SOX': 'SOXX', 'yahoo:^SOX': 'SOXX',
};

/** Panel satırının seans dışı fiyatı hangi sembolden okunur? ABD hissesi, ETF'si ya da endeksi değilse null. */
export function extendedSource({ id, unit }) {
  if (INDEX_FUND[id]) return { symbol: INDEX_FUND[id], index: true };
  const symbol = id.startsWith('yahoo:') ? id.slice(6) : null;
  return symbol && unit === 'usd' && normalizeSymbol(symbol) === symbol && !symbol.endsWith('-USD') ? { symbol, index: false } : null;
}

const toCode = (symbol) => symbol.replaceAll('-', '.');

// Tatil günlerinde saat yerine yalnızca tarih ("2026-11-25") gelebilir: o zaman gün o tarihtir, an kesin değildir.
const exactTime = (text) => /T\d/.test(String(text ?? ''));
const dayOf = (text, ms) => (exactTime(text) ? nyDate(ms) : String(text).slice(0, 10));

/** CNBC yanıtı → Map(kod → { open, date, close, at, exact, ext }). ext: son seans dışı işlem. */
export function parseExtended(json) {
  const out = new Map();
  for (const q of quotesOf(json)) {
    const close = number(q.last);
    const at = time(q.last_time);
    if (close == null || at == null || q.countryCode !== 'US' || q.type !== 'STOCK') continue;
    const e = q.ExtendedMktQuote;
    const price = number(e?.last);
    const extAt = time(e?.last_time);
    const session = { PRE_MKT: 'pre', POST_MKT: 'post' }[e?.type];
    out.set(q.symbol, {
      open: q.curmktstatus === 'REG_MKT' && Date.now() - at < QUIET, date: dayOf(q.last_time, at), close, at, exact: exactTime(q.last_time),
      ext: price > 0 && extAt != null && session ? { price, at: extAt, session, day: dayOf(e.last_time, extAt), exact: exactTime(e.last_time) } : null,
    });
  }
  return out;
}

const SESSIONS = [['pre', 'preMarket'], ['post', 'postMarket'], ['night', 'overnightMarket']];

/** Yahoo kotasyonu → { regAt, state, list }. list: fiyatı ve saati bilinen seans dışı işlemler. */
export function parseYahoo(q) {
  const list = [];
  for (const [session, key] of SESSIONS) {
    const price = q[`${key}Price`];
    const at = q[`${key}Time`];
    if (price > 0 && at > 0) list.push({ price, at: at * 1000, session });
  }
  return { regAt: q.regularMarketTime > 0 ? q.regularMarketTime * 1000 : null, close: q.regularMarketPrice, state: q.marketState, list };
}

const later = (a, b) => (!a || (b && b.at > a.at) ? b : a);

/**
 * ABD hisse ve ETF'lerinin açılış öncesi, kapanış sonrası ve gece seansı fiyatları.
 * CNBC açılış öncesi ile kapanış sonrasını verir; gece seansı (20:00-04:00 ET) yalnızca
 * Yahoo'da vardır. İki kaynaktan hangisi daha yeni geçerli bir işlem gösteriyorsa o kullanılır;
 * biri erişilemezse diğeriyle devam edilir.
 */
export class Extended {
  #get;
  #getYahoo;
  #quotes = new Map();
  #yahoo = new Map();
  #inflight = new Map();
  #yahooError;

  constructor(get = cnbc, getYahoo = getYahooQuotes) {
    this.#get = get;
    this.#getYahoo = getYahoo;
  }

  /** Sembollerin fiyatını tazeler. Hata fırlatmaz: bu ek bilgi gelmezse sayfanın geri kalanı etkilenmez. */
  async load(symbols, { force = false } = {}) {
    await this.#both([REF], force);
    if (this.#open() === false) await this.#both(symbols.filter((s) => s !== REF), force);
  }

  #both(symbols, force) {
    const quiet = (job) => job.catch((e) => {
      if (!(e instanceof MarketError)) console.error(e);
    });
    const yahoo = this.#fetch('yahoo', this.#yahoo, symbols, force, YAHOO_BATCH, (part) => this.#requestYahoo(part)).then(
      () => this.#yahooStatus(null),
      (e) => this.#yahooStatus(e instanceof MarketError ? e.message : (console.error(e), 'Beklenmeyen hata.')),
    );
    return Promise.all([quiet(this.#fetch('cnbc', this.#quotes, symbols, force, BATCH, (part) => this.#request(part))), yahoo]);
  }

  /** Gece seansı kaynağının durumu yalnızca değiştiğinde günlüğe yazılır. */
  #yahooStatus(error) {
    if (error === this.#yahooError) return;
    this.#yahooError = error;
    if (error) console.warn(`Gece seansı fiyatları alınamıyor: ${error}`);
    else console.log('Gece seansı fiyatları alınıyor.');
  }

  async #fetch(source, store, symbols, force, size, request) {
    const now = Date.now();
    const stale = [...new Set(symbols)].filter((s) => force || now - (store.get(s)?.fetchedAt ?? -Infinity) >= TTL);
    const jobs = [];
    for (let i = 0; i < stale.length; i += size) {
      const part = stale.slice(i, i + size);
      const key = `${source}:${part.join()}`;
      if (!this.#inflight.has(key)) this.#inflight.set(key, request(part).finally(() => this.#inflight.delete(key)));
      jobs.push(this.#inflight.get(key));
    }
    await Promise.all(jobs);
  }

  async #request(symbols) {
    const found = parseExtended(await this.#get(quoteUrl(symbols.map(toCode))));
    const fetchedAt = Date.now();
    // Yanıtta olmayan sembol de kaydedilir; her soruşta yeniden istenmez.
    for (const s of symbols) this.#quotes.set(s, { ...found.get(toCode(s)), fetchedAt });
  }

  async #requestYahoo(symbols) {
    const found = new Map((await this.#getYahoo(symbols)).map((q) => [q.symbol, parseYahoo(q)]));
    const fetchedAt = Date.now();
    for (const s of symbols) this.#yahoo.set(s, { ...found.get(s), fetchedAt });
  }

  #fresh(store, symbol) {
    const q = store.get(symbol);
    return q && Date.now() - q.fetchedAt < MAX_AGE ? q : null;
  }

  #ref() {
    const q = this.#fresh(this.#quotes, REF);
    return q?.date ? q : null;
  }

  #yahooRef() {
    const q = this.#fresh(this.#yahoo, REF);
    return q?.regAt ? q : null;
  }

  /** Normal seans sürüyor mu? Hiçbir kaynaktan bilinmiyorsa null. */
  #open() {
    const ref = this.#ref();
    if (ref) return ref.open;
    const y = this.#yahooRef();
    return y ? y.state === 'REGULAR' : null;
  }

  /** CNBC'deki son seans dışı işlem; son seanstan önceyse null. */
  #fromCnbc(symbol) {
    const ref = this.#ref();
    const q = this.#fresh(this.#quotes, symbol);
    if (!ref || !q?.ext) return null;
    // Son seanstan önceki işlem eskidir: o günün sabahı ya da bir önceki günün akşamı.
    const day = q.ext.day;
    return (q.ext.session === 'pre' ? day <= ref.date : day < ref.date) ? null : q.ext;
  }

  /** Yahoo'daki en yeni seans dışı işlem; son normal seansın kapanışından önceyse sayılmaz. */
  #fromYahoo(symbol) {
    const ref = this.#yahooRef();
    const q = this.#fresh(this.#yahoo, symbol);
    if (!ref || !q?.list) return null;
    return q.list.filter((x) => x.at > ref.regAt).reduce(later, null);
  }

  /** SPY'nin bilinen son işlem anı (normal seans ya da seans dışı). */
  #lastTrade() {
    const c = this.#ref();
    const y = this.#yahooRef();
    const times = [y?.regAt, ...(y?.list ?? []).map((x) => x.at), c?.ext?.exact ? c.ext.at : null];
    if (c?.exact) times.push(c.at);
    const known = times.filter((t) => t > 0);
    return known.length ? Math.max(...known) : null;
  }

  /**
   * Borsanın şu anki durumu: regular | pre | post | night | closed. Saat bir seansı gösterse de
   * SPY'de son 15 dakikada işlem yoksa (tatil, servis kesintisi) borsa kapalı sayılır.
   * Hiçbir kaynak cevap vermiyorsa null.
   */
  session() {
    const open = this.#open();
    if (open) return 'regular';
    const now = Date.now();
    const clock = clockSession(now);
    if (clock === 'closed') return 'closed';
    const last = this.#lastTrade();
    if (last == null) return open === false ? 'closed' : null;
    if (now - last > QUIET) return 'closed';
    if (clock !== 'regular') return clock;
    // Normal seans saatinde normal seans yoksa: erken kapanış günü öğleden sonra ya da açılıştan hemen önce.
    const reg = this.#yahooRef()?.regAt ?? this.#ref()?.at;
    return reg && nyDate(reg) === nyDate(now) ? 'post' : 'pre';
  }

  /** Normal seans dışında borsa açıkken şu anki işlem günü; değilse null. */
  tradingDay() {
    return ['pre', 'post', 'night'].includes(this.session()) ? tradingDayOf(Date.now()) : null;
  }

  /** Sembolün son normal seans fiyatı: { value, at, date }. */
  regular(symbol) {
    const y = this.#fresh(this.#yahoo, symbol);
    if (y?.regAt && y.close > 0) return { value: y.close, at: y.regAt, date: nyDate(y.regAt) };
    const c = this.#fresh(this.#quotes, symbol);
    return c?.date && c.close > 0 ? { value: c.close, at: c.exact ? c.at : null, date: c.date } : null;
  }

  /** Son normal seanstan sonraki en yeni işlem: { price, at, session }. Saati kesin bilinmeyen işlem sayılmaz. */
  trade(symbol) {
    const c = this.#fromCnbc(symbol);
    return later(c?.exact ? c : null, this.#fromYahoo(symbol));
  }

  /** Normal seans dışında borsa açıkken portföy kotasyonunun güncel hâli: { price, prevClose, date, time }. */
  liveQuote(symbol, q) {
    const day = this.tradingDay();
    if (!day || !(q?.price > 0)) return q;
    const r = liveValue({ value: q.price, prev: q.prevClose, date: q.date, at: (q.time ?? 0) * 1000 }, this.trade(symbol), day);
    return r.value === q.price && r.date === q.date ? q : { ...q, price: r.value, prevClose: r.prev, date: r.date };
  }

  /** Borsa kapalıyken son seans dışı fiyat: { price, pct, at, session }. Borsa açıkken ya da işlem yoksa null. Yüzde, verilirse ekranda görünen kapanışa göredir. */
  of(symbol, shown = null) {
    if (this.session() !== 'closed') return null;
    const ext = later(this.#fromCnbc(symbol), this.#fromYahoo(symbol));
    const close = shown > 0 ? shown : this.#fresh(this.#quotes, symbol)?.close ?? this.#fresh(this.#yahoo, symbol)?.close;
    if (!ext || !(close > 0)) return null;
    return { price: ext.price, pct: ext.price / close - 1, at: ext.at, session: ext.session };
  }
}
