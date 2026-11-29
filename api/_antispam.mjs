/* Захист форм замовлення та заявки для бізнесу від спаму.

   Навіщо: 29 листопада 2026 в Telegram-групу прилетіла хвиля
   фальшивих замовлень — вигадані імена, абсурдні кількості (× 99),
   образливий текст у полі імені. Грошам ніщо не загрожувало
   (усі такі замовлення лишаються «очікує оплати»), але група
   перестала бути придатною для роботи.

   Що тут є — п'ять незалежних рубежів, кожен дешевий:

     1. fromOurSite()  — запит має прийти зі сторінки нашого домену.
                         Браузер завжди шле Origin на POST; скрипт,
                         який гатить напряму в API, зазвичай — ні.
     2. honeypotFilled() — приманка: приховане поле pf_extra, якого
                         живий покупець не бачить. Заповнене — бот.
     3. tooFast()      — форму відправили швидше, ніж за 3 секунди
                         після завантаження сторінки. Людина так
                         не вміє, навіть з автозаповненням.
     4. overLimit()/noteHit() — не більше 4 звернень з однієї IP
                         за 10 хвилин. РАХУЄМО лише ті, що дійшли
                         до Telegram: чесний покупець, який двічі
                         помилився в телефоні, квоту не витрачає.
     5. looksLikeName() — ім'я має бути схоже на ім'я: літери,
                         пробіли, дефіс, апостроф. Ні цифр, ні
                         дужок, ні брані.

   Чого тут НЕМАЄ і бути не може: гарантії. Кодом спам робиться
   дорогим і зникає з Telegram, але людину, яка дуже захоче,
   остаточно зупиняє лише капча (Cloudflare Turnstile) або
   Attack Challenge Mode у Vercel.

   Пам'ять лімітера живе в екземплярі функції. Vercel тримає
   екземпляри теплими, тож для одного джерела лімітер працює;
   при великому розкиді екземплярів — частково. Це свідомий
   компроміс: без зовнішнього сховища точніше не буде.
*/

/* ---------- межі кількості ---------- */
/* Роздріб. Хто хоче більше — йде через форму «Для бізнесу»,
   де з ним говорять живі люди. */
export const MAX_PER_ITEM = 20;
export const MAX_TOTAL_QTY = 50;

/* ---------- 1. Запит зі сторінки нашого сайту? ---------- */
const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };

export function fromOurSite(req) {
  const site = (process.env.SITE_URL || process.env.URL || '').replace(/\/+$/, '');
  const ours = hostOf(site);
  if (!ours) return true;                 // домен не налаштований — не блокуємо нікого

  /* Свій хост — це сам домен, його www і технічні адреси Vercel
     (щоб форма працювала, коли сайт відкрили за ...vercel.app). */
  const mine = (h) => !!h && (h === ours || h === `www.${ours}` || h.endsWith('.vercel.app'));

  /* Origin — головний сигнал: браузер шле його на кожен POST,
     скрипт, який гатить напряму в API, зазвичай ні. Якщо Origin є
     і він чужий — це точно не наша сторінка. */
  const origin = String(req.headers?.origin || '');
  if (origin) return mine(hostOf(origin));

  /* Origin немає. Запасний сигнал — Referer: у vercel.json стоїть
     Referrer-Policy: strict-origin-when-cross-origin, тобто для
     свого ж домену браузер надсилає повну адресу сторінки.
     Два незалежні сигнали поруч означають: щоб заблокувати живого
     покупця, його браузер мусив би не надіслати НІ Origin, НІ
     Referer — такого браузера в природі немає. */
  return mine(hostOf(String(req.headers?.referer || '')));
}

/* ---------- 2. Приманка ---------- */
export const honeypotFilled = (body) => String(body?.pf_extra ?? '').trim() !== '';

/* ---------- 3. Надто швидка відправка ---------- */
const MIN_FILL_MS = 3000;

export function tooFast(body) {
  const ms = Number(body?.elapsed);
  /* Поле відсутнє або нечитне — не чіпаємо: так виглядає стара
     вкладка, відкрита до оновлення сайту. Караємо лише явну
     неправдоподібність. */
  if (!Number.isFinite(ms) || ms < 0) return false;
  return ms < MIN_FILL_MS;
}

/* ---------- 4. Ліміт частоти ---------- */
const WINDOW_MS = 10 * 60 * 1000;
const MAX_IN_WINDOW = 4;
const hits = new Map();

export const clientIp = (req) => {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd
      || String(req.headers?.['x-real-ip'] || '').trim()
      || req.socket?.remoteAddress
      || 'unknown';
};

const fresh = (list, now) => list.filter((t) => now - t < WINDOW_MS);

export function overLimit(ip, tag = 'order') {
  const now = Date.now();
  const list = fresh(hits.get(`${tag}|${ip}`) || [], now);
  return list.length >= MAX_IN_WINDOW;
}

export function noteHit(ip, tag = 'order') {
  const now = Date.now();
  /* Груба межа пам'яті: краще скинути облік, ніж рости без кінця. */
  if (hits.size > 5000) hits.clear();
  const key = `${tag}|${ip}`;
  const list = fresh(hits.get(key) || [], now);
  list.push(now);
  hits.set(key, list);
}

/* ---------- 5. Ім'я ---------- */
/* Літери будь-якої мови, пробіли, дефіс, апостроф, точка (для
   ініціалів). Усе інше — цифри, дужки, @, слеші, емодзі — ні. */
const NAME_SHAPE = /^[\p{L}\p{M}][\p{L}\p{M}\s'’.\-]*$/u;

/* Короткий список очевидної брані. Латинські корені безпечні для
   кириличних прізвищ і навпаки. Свідомо НЕ беремо «сука» — є
   справжні прізвища Сукач, Сукало. Якщо треба — список можна
   доповнити, він тут один на обидві форми. */
const ABUSE = /(хуй|хуя|хуе|хує|пизд|бляд|блят|єбан|ебан|ёбан|заєб|заеб|мудак|гандон|підор|пидор|fuck|shit|cunt|dick|asshole|bitch)/i;

/* min=3 для замовлення (там просять прізвище та ім'я), min=2 для
   заявки бізнесу (там одне ім'я, і «Ян» — цілком ім'я). */
export function looksLikeName(s, min = 3) {
  const v = String(s ?? '').trim();
  if (v.length < min || v.length > 80) return false;
  if (!NAME_SHAPE.test(v)) return false;
  if (!/\p{L}{2}/u.test(v)) return false;   // хоч одна пара літер поруч
  if (ABUSE.test(v)) return false;
  return true;
}

/* ---------- Посилання в коментарі ---------- */
/* Покупцеві немає чого вставляти URL у коментар до доставки,
   а спам майже завжди з посиланням. Зону .ua свідомо не беремо:
   хтось може згадати purrfect.com.ua. */
const LINKISH = /(https?:\/\/|www\.[a-z0-9-]|\b[a-z0-9-]{2,}\.(?:com|net|org|ru|xyz|top|info|biz|online|site|shop|club|link|pw)\b)/i;

export const hasLink = (s) => LINKISH.test(String(s ?? ''));

/* ---------- Спільна відповідь ---------- */
/* Одне формулювання на всі рубежі, крім імені: не підказуємо
   спамерові, який саме рубіж він зачепив. */
export const REJECT = 'Не вдалося обробити форму. Оновіть сторінку й спробуйте ще раз.';
export const REJECT_RATE = 'Схоже, замовлення вже надіслано. Якщо потрібно ще одне — зателефонуйте нам, ми оформимо вручну.';
