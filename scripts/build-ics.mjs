// Gera a agenda (.ics) que o iPhone assina. Roda no GitHub Actions a cada hora.
import admin from 'firebase-admin';
import fs from 'node:fs';
const sa = JSON.parse(process.env.FIREBASE_SA || '{}');
if (!sa.project_id) { console.log('FIREBASE_SA não configurado — pulando agenda.'); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();
const meta = await db.doc('meta/main').get();
const tok = meta.exists ? meta.data()?.cfg?.icsToken : null;
if (!tok || !/^[a-z0-9]{20,}$/i.test(tok)) { console.log('Agenda ainda não ativada no app (Configurações → Lembretes).'); process.exit(0); }
const ag = await db.doc('meta/agenda').get();
const evs = ag.exists ? (ag.data().eventos || []) : [];
const esc = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const brl = v => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const ymd = d => d.replace(/-/g, '');
const next = d => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10).replace(/-/g, ''); };
const fold = l => { const out = []; let s = l; while (Buffer.byteLength(s) > 74) { let n = 74; while (Buffer.byteLength(s.slice(0, n)) > 74) n--; out.push(s.slice(0, n)); s = ' ' + s.slice(n); } out.push(s); return out.join('\r\n'); };
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Orcamento da Familia//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
  'X-WR-CALNAME:Contas da Família', 'X-WR-TIMEZONE:America/Sao_Paulo', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
for (const e of evs) {
  const tit = (e.venc ? '⚠️ VENCIDA: ' : '💸 ') + e.t + ' — ' + brl(e.v);
  L.push('BEGIN:VEVENT', 'UID:' + e.id + '@orcamento-familia', 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + ymd(e.d), 'DTEND;VALUE=DATE:' + next(e.d),
    'SUMMARY:' + esc(tit), 'DESCRIPTION:' + esc((e.sub ? e.sub + '\n' : '') + 'Valor: ' + brl(e.v) + '\nAbra o app Orçamento da Família para marcar como pago.'),
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc('Amanhã vence: ' + e.t + ' — ' + brl(e.v)), 'TRIGGER:-PT15H', 'END:VALARM',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc('Vence hoje: ' + e.t + ' — ' + brl(e.v)), 'TRIGGER:PT9H', 'END:VALARM',
    'END:VEVENT');
}
L.push('END:VCALENDAR');
fs.mkdirSync('../_site/cal', { recursive: true });
fs.writeFileSync(`../_site/cal/${tok}.ics`, L.map(fold).join('\r\n') + '\r\n');
console.log(`Agenda gerada com ${evs.length} evento(s).`);
