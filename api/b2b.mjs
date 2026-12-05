/* Приймає заявку з розділу «Для бізнесу» і надсилає її в Telegram.

   Змінні середовища — ті самі, що й для замовлень:
     TELEGRAM_BOT_TOKEN
     TELEGRAM_CHAT_ID

   Якщо Telegram не налаштовано, функція поверне помилку: краще показати
   покупцеві прямі контакти, ніж мовчки загубити заявку.
*/

import { sendJson, readJson } from './_http.mjs';
import {
  fromOurSite, honeypotFilled, tooFast,
  clientIp, overLimit, noteHit, looksLikeName, looksJunk,
  BUSINESS_TYPES, REJECT, REJECT_RATE
} from './_antispam.mjs';

const clean = (s, max = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const tgEscape = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

async function notifyTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) {
    console.error('[b2b] Telegram не налаштовано — заявку нікуди надіслати');
    return false;
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chat,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      })
    });
    if (!res.ok) console.error('[b2b] Telegram:', res.status, await res.text());
    return res.ok;
  } catch (err) {
    console.error('[b2b] Telegram:', err);
    return false;
  }
}

export default async function handler(req, res) {
  const json = (body, status = 200) => sendJson(res, body, status);

  if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);

  /* Ті самі рубежі, що й у формі замовлення: інакше спам просто
     переїде сюди — ця форма теж пише в ту саму групу Telegram.
     Докладніше про кожен рубіж — у _antispam.mjs. */
  if (!fromOurSite(req)) {
    console.warn('[b2b] відхилено: чужий Origin', req.headers?.origin || '(немає)');
    return json({ ok: false, error: REJECT }, 403);
  }

  const ip = clientIp(req);
  if (overLimit(ip, 'b2b')) {
    console.warn('[b2b] відхилено: перевищено ліміт частоти', ip);
    return json({ ok: false, error: REJECT_RATE }, 429);
  }

  let body;
  try {
    body = await readJson(req);
  } catch {
    return json({ ok: false, error: 'Очікується JSON' }, 400);
  }

  if (honeypotFilled(body)) {
    console.warn('[b2b] відхилено: заповнена приманка', ip);
    return json({ ok: false, error: REJECT }, 400);
  }
  if (tooFast(body)) {
    console.warn('[b2b] відхилено: форму надіслано за', body.elapsed, 'мс', ip);
    return json({ ok: false, error: REJECT }, 400);
  }

  const name = clean(body?.name, 120);
  const contact = clean(body?.contact, 120);
  const business = clean(body?.business, 80);
  const volume = clean(body?.volume, 40);
  const comment = clean(body?.comment, 800);

  /* Ім'я — як ім'я. Контакт і коментар не фільтруємо на посилання:
     бізнес цілком законно пише t.me/… або адресу свого сайту. */
  if (!looksLikeName(name, 2)) {
    return json({ ok: false, error: 'Вкажіть справжнє імʼя — лише літери, дефіс чи апостроф' }, 400);
  }
  if (contact.length < 5 || looksJunk(contact)) {
    return json({ ok: false, error: 'Вкажіть телефон або Telegram' }, 400);
  }
  /* Тип бізнесу приходить із випадного списку, тож мусить бути одним
     із його варіантів. У спамі 5 грудня тут стояло «test» — отже,
     запит склали не нашою формою. */
  if (!BUSINESS_TYPES.has(business)) {
    console.warn('[b2b] відхилено: тип бізнесу не зі списку —', JSON.stringify(business), ip);
    return json({ ok: false, error: 'Оберіть тип бізнесу' }, 400);
  }

  const message = [
    '🤝 <b>Заявка на співпрацю</b>',
    '',
    `👤 ${tgEscape(name)}`,
    `📞 ${tgEscape(contact)}`,
    `🏢 ${tgEscape(business)}`,
    volume ? `📦 Орієнтовно: ${tgEscape(volume)} фл.` : null,
    comment ? `\n💬 ${tgEscape(comment)}` : null
  ].filter(Boolean).join('\n');

  noteHit(ip, 'b2b');
  const sent = await notifyTelegram(message);
  if (!sent) return json({ ok: false, error: 'Не вдалося надіслати заявку' }, 503);

  return json({ ok: true });
}
