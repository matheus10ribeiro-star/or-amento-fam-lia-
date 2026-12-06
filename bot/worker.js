// 🤖 Bot do Telegram do Orçamento da Família (Cloudflare Worker, plano gratuito)
// Lança despesas/receitas por foto ou texto (com IA), avisa o outro quando alguém lança algo
// e manda os lembretes de vencimento todo dia às 9h.
// Segredos (configurados pelo GitHub Actions): TELEGRAM_TOKEN, FIREBASE_SA, GEMINI_KEY, APP_URL

const MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-flash-latest', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-2.5-flash'];
const espera = ms => new Promise(r => setTimeout(r, ms));
const FORMAS = ['Pix', 'Débito', 'Crédito', 'Dinheiro', 'Boleto', 'Desconto em folha'];
let TOKEN_CACHE = null;

/* ---------------- utilidades ---------------- */
const brl = v => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const h = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hojeBR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const addDias = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const fmtD = d => d ? d.split('-').reverse().join('/') : '';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const b64 = buf => { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
async function sha(s) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 40); }
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ');

/* ---------------- Firestore (REST + conta de serviço) ---------------- */
function sa(env) { return JSON.parse(env.FIREBASE_SA); }
async function gToken(env) {
  if (TOKEN_CACHE && TOKEN_CACHE.exp > Date.now() + 60e3) return TOKEN_CACHE.t;
  const s = sa(env), now = Math.floor(Date.now() / 1000);
  const enc = o => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({ iss: s.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const pem = s.private_key.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + unsigned + '.' + sig });
  const j = await r.json(); if (!j.access_token) throw new Error('Falha no login do Google: ' + JSON.stringify(j));
  TOKEN_CACHE = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }; return j.access_token;
}
const base = env => `https://firestore.googleapis.com/v1/projects/${sa(env).project_id}/databases/(default)/documents`;
function toFS(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFS) } };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, toFS(x)])) } };
  return { stringValue: String(v) };
}
function fromFS(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue; if ('integerValue' in v) return Number(v.integerValue); if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue; if ('nullValue' in v) return null; if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFS);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromFS(x)]));
  return null;
}
const docObj = d => d && d.fields ? Object.fromEntries(Object.entries(d.fields).map(([k, x]) => [k, fromFS(x)])) : null;
async function fs(env, path, opt = {}) {
  const r = await fetch(base(env) + path, { ...opt, headers: { authorization: 'Bearer ' + await gToken(env), 'content-type': 'application/json', ...(opt.headers || {}) } });
  if (r.status === 404) return null; const j = await r.json(); if (!r.ok) throw new Error('Firestore ' + r.status + ': ' + JSON.stringify(j).slice(0, 300)); return j;
}
const getDoc = async (env, p) => docObj(await fs(env, '/' + p));
const setDoc = (env, p, data) => fs(env, '/' + p, { method: 'PATCH', body: JSON.stringify({ fields: toFS(data).mapValue.fields }) });
const delDoc = (env, p) => fs(env, '/' + p, { method: 'DELETE' });
async function mergeDoc(env, p, data) { const mask = Object.keys(data).map(k => 'updateMask.fieldPaths=' + encodeURIComponent('`' + k + '`')).join('&'); return fs(env, '/' + p + '?' + mask, { method: 'PATCH', body: JSON.stringify({ fields: toFS(data).mapValue.fields }) }); }
async function listCol(env, c) { const out = []; let tok = ''; do { const j = await fs(env, `/${c}?pageSize=300${tok ? '&pageToken=' + tok : ''}`); (j?.documents || []).forEach(d => out.push({ id: d.name.split('/').pop(), ...docObj(d) })); tok = j?.nextPageToken || ''; } while (tok); return out; }
async function query(env, col, field, op, value) {
  const j = await fs(env, ':runQuery', { method: 'POST', body: JSON.stringify({ structuredQuery: { from: [{ collectionId: col }], where: { fieldFilter: { field: { fieldPath: field }, op, value: toFS(value) } }, limit: 200 } }) });
  return (j || []).filter(x => x.document).map(x => ({ id: x.document.name.split('/').pop(), ...docObj(x.document) }));
}

/* ---------------- Telegram ---------------- */
async function tg(env, method, body) { const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return r.json(); }
const send = (env, chat, text, kb) => tg(env, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(kb ? { reply_markup: { inline_keyboard: kb } } : {}) });

/* ---------------- IA (Gemini) ---------------- */
async function gemini(env, parts, partsRaw) {
  const corpo = '{"contents":[{"role":"user","parts":' + (partsRaw || JSON.stringify(parts)) + '}],"generationConfig":{"responseMimeType":"application/json","temperature":0.1}}';
  let last;
  for (const m of MODELS) {
    for (let tent = 0; tent < 2; tent++) {
      let r, j;
      try { r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${env.GEMINI_KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: corpo }); j = await r.json(); }
      catch (e) { last = String(e.message || e); await espera(800); continue; }
      if (r.ok) { const t = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join(''); if (t.includes('{')) return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); last = 'resposta vazia'; break; }
      last = (j?.error?.message || JSON.stringify(j)).slice(0, 200);
      if ([429, 500, 503, 504].includes(r.status)) { if (tent === 0) { await espera(1500); continue; } break; } // ocupado: tenta de novo e depois o próximo modelo
      if (r.status === 404 || r.status === 400) break; // modelo não existe: próximo
      throw new Error('IA indisponível: ' + last);
    }
  }
  throw new Error(/demand|overload|UNAVAILABLE|quota|exhaust/i.test(last || '') ? 'a IA do Google está sobrecarregada agora — tente de novo em alguns minutos' : 'IA indisponível: ' + last);
}
function prompt(cfg, hoje, texto) {
  return `Você organiza as finanças de uma família no Brasil. ${texto ? 'Interprete esta mensagem: "' + texto + '"' : 'Leia este comprovante/recibo/nota fiscal/print de Pix.'}
Responda SOMENTE JSON: {"tipo":"despesa" ou "receita","descricao":"curta: estabelecimento + o que foi","valor":número total (ponto decimal),"data":"AAAA-MM-DD","categoria":uma destas exatamente: ${JSON.stringify(cfg.catDesp || [])} (se receita: ${JSON.stringify(cfg.catRec || [])}),"fixa_ou_variavel":"Fixa" para contas mensais (luz, água, internet, aluguel, mensalidade) senão "Variável","forma":uma de ${JSON.stringify(FORMAS)} ou "","observacao":"itens principais em poucas palavras"}
Hoje é ${hoje}. "ontem" = ${addDias(hoje, -1)}. Se não houver data, use hoje. Se não houver valor, use 0.`;
}


/* ---------------- IA para o app (sem App Check: usa a chave do Gemini do bot) ---------------- */
const APP_ORIGIN = 'https://matheus10ribeiro-star.github.io';
const CORS = { 'access-control-allow-origin': APP_ORIGIN, 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'POST,OPTIONS', 'access-control-max-age': '86400', 'vary': 'origin' };
let JWKS = null;
const b64urlDec = x => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - x.length % 4) % 4)), c => c.charCodeAt(0));
async function verificarLogin(env, tok) {
  const [h64, p64, s64] = String(tok || '').split('.'); if (!s64) throw new Error('sem login');
  const hd = JSON.parse(new TextDecoder().decode(b64urlDec(h64))), pl = JSON.parse(new TextDecoder().decode(b64urlDec(p64)));
  if (!JWKS || JWKS.exp < Date.now()) { const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'); JWKS = { keys: (await r.json()).keys || [], exp: Date.now() + 3600e3 }; }
  const jwk = JWKS.keys.find(k => k.kid === hd.kid); if (!jwk) { JWKS = null; throw new Error('chave de login desconhecida'); }
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDec(s64), new TextEncoder().encode(h64 + '.' + p64))) throw new Error('login inválido');
  const pid = sa(env).project_id, now = Date.now() / 1000;
  if (pl.aud !== pid || pl.iss !== 'https://securetoken.google.com/' + pid || pl.exp < now || !pl.email_verified) throw new Error('login inválido ou expirado');
  const lista = (await getDoc(env, 'acesso/lista'))?.emails || [];
  if (!lista.includes(String(pl.email).toLowerCase())) throw new Error('e-mail sem acesso');
  return pl.email;
}
async function iaApp(req, env) {
  const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, 'content-type': 'application/json' } });
  try { await verificarLogin(env, (req.headers.get('authorization') || '').replace(/^Bearer /, '')); } catch (e) { return json({ erro: e.message }, 401); }
  try {
    // o corpo já chega no formato do Gemini (lista de partes); não é reprocessado para gastar pouca CPU
    const partes = await req.text();
    if (!partes.startsWith('[') || partes.length > 30e6) return json({ erro: 'arquivo inválido ou grande demais' }, 400);
    return json({ ok: true, resultado: await gemini(env, null, partes) });
  } catch (e) { return json({ erro: String(e.message || e).slice(0, 300) }, 500); }
}

/* ---------------- lógica do app ---------------- */
async function meta(env) { return (await getDoc(env, 'meta/main')) || { cfg: {} }; }
async function userByChat(env, chat) { const u = await query(env, 'users', 'tgChat', 'EQUAL', chat); return u[0] || null; }
function quemKey(cfg, u) { const n = norm(u?.nome || ''); if (n && norm(cfg.p2 || '').startsWith(n.split(' ')[0])) return 'p2'; if (n && norm(cfg.p1 || '').startsWith(n.split(' ')[0])) return 'p1'; return u?.pessoa || 'p1'; }
async function salvarAnexo(env, b, mime, nome, por) {
  const id = uid(), CH = 700000, parts = Math.ceil(b.length / CH);
  for (let i = 0; i < parts; i++) await setDoc(env, `anexop/${id}_${i}`, { d: b.slice(i * CH, (i + 1) * CH) });
  await setDoc(env, `anexos/${id}`, { id, mime, partes: parts, thumb: '', nome, w: 0, h: 0, tam: Math.round(b.length * 0.75), em: Date.now(), por });
  return id;
}
async function lancar(env, chat, u, r, anexoId) {
  const m = await meta(env), cfg = m.cfg || {}, kind = r.tipo === 'receita' ? 'rec' : 'desp';
  const cats = kind === 'rec' ? (cfg.catRec || []) : (cfg.catDesp || []);
  const cat = cats.includes(r.categoria) ? r.categoria : (cats.find(c => /outros/i.test(c)) || cats[0] || 'Outros');
  const valor = Math.round((typeof r.valor === 'string' ? parseFloat(r.valor.replace(/\./g, '').replace(',', '.')) : +r.valor || 0) * 100) / 100;
  if (!(valor > 0)) { await send(env, chat, '🤔 Não consegui achar o valor. Mande de novo com o valor, ex.: <i>mercado 150,90</i>'); return; }
  const now = Date.now(), id = uid(), data = /^\d{4}-\d{2}-\d{2}$/.test(r.data || '') ? r.data : hojeBR();
  const doc = { id, desc: (r.descricao || 'Lançamento').slice(0, 80), valor, data, cat, tipo: r.fixa_ou_variavel === 'Fixa' ? 'Fixa' : 'Variável', pessoa: quemKey(cfg, u), obs: (r.observacao || '').slice(0, 200), _por: u.id, _em: now, _c: now, via: 'telegram' };
  if (kind === 'desp') { doc.status = 'Pago'; doc.forma = FORMAS.includes(r.forma) ? r.forma : 'Pix'; }
  if (anexoId) doc.anexos = [anexoId];
  await setDoc(env, `${kind}/${id}`, doc);
  const kb = [[{ text: '✏️ Mudar categoria', callback_data: `c|${kind}|${id}|0` }, { text: '↩️ Desfazer', callback_data: `x|${kind}|${id}` }]];
  if (kind === 'desp') kb.push([{ text: '⏳ Ainda vou pagar', callback_data: `a|${id}` }, { text: '📱 Abrir app', url: env.APP_URL || 'https://telegram.org' }]);
  await send(env, chat, `✅ <b>${kind === 'rec' ? 'Receita' : 'Despesa'} lançada</b>\n${h(doc.desc)} — <b>${brl(valor)}</b>\n🏷 ${h(cat)} · ${doc.tipo}${doc.forma ? ' · ' + h(doc.forma) : ''}\n📅 ${fmtD(data)}${anexoId ? '\n📎 comprovante guardado' : ''}\n\n<i>Se algo estiver errado, use os botões ou edite no app.</i>`, kb);
}
async function resumo(env) {
  const hoje = hojeBR(), m = hoje.slice(0, 7), [rec, desp] = await Promise.all([listCol(env, 'rec'), listCol(env, 'desp')]);
  const inM = x => (x.comp || String(x.data).slice(0, 7)) === m;
  const R = rec.filter(inM).reduce((s, x) => s + (+x.valor || 0), 0), Ds = desp.filter(inM), D = Ds.reduce((s, x) => s + (+x.valor || 0), 0), ap = Ds.filter(x => x.status === 'A pagar').reduce((s, x) => s + (+x.valor || 0), 0);
  const cat = {}; Ds.forEach(x => cat[x.cat] = (cat[x.cat] || 0) + (+x.valor || 0));
  const top = Object.entries(cat).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c, v]) => `• ${h(c)}: ${brl(v)}`).join('\n');
  return `📊 <b>Resumo de ${m.split('-').reverse().join('/')}</b>\n💵 Receitas: ${brl(R)}\n🧾 Despesas: ${brl(D)}${ap ? ` (a pagar: ${brl(ap)})` : ''}\n${R - D >= 0 ? '✅' : '⚠️'} Saldo: <b>${brl(R - D)}</b>\n\n<b>Onde mais gastaram:</b>\n${top || '—'}`;
}
async function vencimentos(env, dias) {
  const ag = await getDoc(env, 'meta/agenda'), ev = (ag?.eventos || []), hoje = hojeBR(), lim = addDias(hoje, dias);
  const L = ev.filter(e => e.d <= lim).sort((a, b) => a.d.localeCompare(b.d));
  if (!L.length) return { txt: '', kb: [] };
  const linha = e => { const n = Math.round((new Date(e.d) - new Date(hoje)) / 864e5); return `${n < 0 ? '🔴' : n === 0 ? '🟠' : '🟡'} ${h(e.t)} — <b>${brl(e.v)}</b>\n    ${n < 0 ? 'venceu há ' + (-n) + ' dia(s)' : n === 0 ? 'vence HOJE' : n === 1 ? 'vence amanhã' : 'vence em ' + n + ' dias'} (${fmtD(e.d)})`; };
  const kb = L.filter(e => e.id.startsWith('d')).slice(0, 8).map(e => [{ text: '✅ Paguei: ' + e.t.slice(0, 28), callback_data: 'p|' + e.id.slice(1) }]);
  return { txt: L.map(linha).join('\n'), kb };
}

/* ---------------- mensagens recebidas ---------------- */
async function onMessage(env, msg) {
  const chat = msg.chat.id, text = (msg.text || msg.caption || '').trim();
  if (text.startsWith('/start')) {
    const code = text.split(/\s+/)[1];
    if (!code) { await send(env, chat, '👋 Olá! Para conectar, abra o app <b>Orçamento da Família</b> → Configurações → Telegram → <b>Conectar meu Telegram</b>.'); return; }
    const u = (await query(env, 'users', 'tgCode', 'EQUAL', code))[0];
    if (!u) { await send(env, chat, '❌ Código inválido ou já usado. Gere um novo no app.'); return; }
    await mergeDoc(env, 'users/' + u.id, { tgChat: chat, tgCode: '', tgNome: msg.from?.first_name || '' });
    await send(env, chat, `✅ Conectado, <b>${h(u.nome || msg.from?.first_name || '')}</b>!\n\nAgora é só me mandar:\n📷 a <b>foto do comprovante</b> (ou PDF/print do Pix), ou\n✍️ um texto, ex.: <i>jantar fora 186,50 no crédito</i>, <i>recebi 300 de freela</i>\n\nComandos: /resumo /vencimentos /ajuda\n\nVocê também vai receber aqui os avisos quando o outro lançar algo e os lembretes de contas às 9h.`);
    return;
  }
  const u = await userByChat(env, chat);
  if (!u) { await send(env, chat, '🔒 Este Telegram ainda não está conectado. No app: Configurações → Telegram → Conectar meu Telegram.'); return; }
  if (/^\/(ajuda|help)/.test(text)) { await send(env, chat, '📷 Mande a foto do comprovante (pode ser como <b>arquivo</b> para qualidade máxima) ou escreva o gasto, ex.: <i>mercado 230 débito</i>.\n\n/resumo — receitas, despesas e saldo do mês\n/vencimentos — contas vencidas e dos próximos 7 dias'); return; }
  if (/^\/resumo/.test(text)) { await send(env, chat, await resumo(env)); return; }
  if (/^\/venc/.test(text)) { const v = await vencimentos(env, 7); await send(env, chat, v.txt ? '📅 <b>Contas a pagar</b>\n\n' + v.txt : '🎉 Nenhuma conta vencida ou vencendo nos próximos 7 dias.', v.kb); return; }
  const cfg = (await meta(env)).cfg || {}, hoje = hojeBR();
  let fileId = null, mime = 'image/jpeg', nome = 'comprovante.jpg';
  if (msg.photo?.length) fileId = msg.photo[msg.photo.length - 1].file_id;
  else if (msg.document && /^(image\/|application\/pdf)/.test(msg.document.mime_type || '')) { fileId = msg.document.file_id; mime = msg.document.mime_type; nome = msg.document.file_name || nome; }
  if (fileId) {
    await tg(env, 'sendChatAction', { chat_id: chat, action: 'typing' });
    const f = await tg(env, 'getFile', { file_id: fileId }); if (!f.ok) { await send(env, chat, '❌ Não consegui baixar o arquivo (máx. 20 MB).'); return; }
    const buf = await (await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${f.result.file_path}`)).arrayBuffer(); const data = b64(buf);
    let r; try { r = await gemini(env, [{ text: prompt(cfg, hoje, text) }, { inlineData: { mimeType: mime, data } }]); } catch (e) { await send(env, chat, '⚠️ ' + h(e.message) + '\nTente de novo ou lance pelo app.'); return; }
    const anexoId = await salvarAnexo(env, data, mime, nome, u.id);
    await lancar(env, chat, u, r, anexoId); return;
  }
  if (text) {
    await tg(env, 'sendChatAction', { chat_id: chat, action: 'typing' });
    let r; try { r = await gemini(env, [{ text: prompt(cfg, hoje, text) }]); }
    catch (e) { const v = text.match(/(\d+[\d.]*,?\d*)/); r = { tipo: /recebi|ganhei|entrou/i.test(text) ? 'receita' : 'despesa', descricao: text.replace(v?.[0] || '', '').trim() || text, valor: v ? v[0] : 0, data: hoje }; }
    await lancar(env, chat, u, r); return;
  }
}

/* ---------------- botões ---------------- */
async function onCallback(env, cb) {
  const chat = cb.message.chat.id, mid = cb.message.message_id, [op, a, b2, c] = cb.data.split('|');
  const u = await userByChat(env, chat); if (!u) { await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: 'Não conectado' }); return; }
  const ans = t => tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: t });
  if (op === 'x') { const d = await getDoc(env, `${a}/${b2}`); if (d?.anexos) for (const id of d.anexos) { const an = await getDoc(env, 'anexos/' + id); for (let i = 0; i < (an?.partes || 0); i++) await delDoc(env, `anexop/${id}_${i}`); await delDoc(env, 'anexos/' + id); }
    await delDoc(env, `${a}/${b2}`); await tg(env, 'editMessageText', { chat_id: chat, message_id: mid, text: '↩️ Lançamento desfeito.' }); return ans('Desfeito'); }
  if (op === 'c') { const cfg = (await meta(env)).cfg || {}, cats = a === 'rec' ? cfg.catRec || [] : cfg.catDesp || [], pg = +c || 0, per = 8, sl = cats.slice(pg * per, pg * per + per);
    const kb = sl.map((t, i) => [{ text: t, callback_data: `s|${a}|${b2}|${pg * per + i}` }]); const nav = []; if (pg > 0) nav.push({ text: '◀️', callback_data: `c|${a}|${b2}|${pg - 1}` }); if ((pg + 1) * per < cats.length) nav.push({ text: '▶️', callback_data: `c|${a}|${b2}|${pg + 1}` }); if (nav.length) kb.push(nav);
    await tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: kb } }); return ans('Escolha a categoria'); }
  if (op === 's') { const cfg = (await meta(env)).cfg || {}, cats = a === 'rec' ? cfg.catRec || [] : cfg.catDesp || [], cat = cats[+c];
    await mergeDoc(env, `${a}/${b2}`, { cat, _em: Date.now(), _por: u.id }); await tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: [[{ text: '🏷 ' + cat + ' ✓', callback_data: `c|${a}|${b2}|0` }, { text: '↩️ Desfazer', callback_data: `x|${a}|${b2}` }]] } }); return ans('Categoria: ' + cat); }
  if (op === 'a' || op === 'p') { await mergeDoc(env, `desp/${a}`, { status: op === 'a' ? 'A pagar' : 'Pago', _em: Date.now(), _por: u.id }); return ans(op === 'a' ? 'Marcada como A pagar' : '✅ Marcada como paga'); }
  return ans('');
}

/* ---------------- avisos (a cada minuto) e lembretes (9h) ---------------- */
async function avisar(env) {
  const est = (await getDoc(env, 'bot/estado')) || {}, now = Date.now();
  if (!est.last) { await setDoc(env, 'bot/estado', { last: now }); return; }
  const novos = []; for (const c of ['desp', 'rec', 'citems']) (await query(env, c, '_c', 'GREATER_THAN', est.last)).forEach(d => novos.push({ c, ...d }));
  if (!novos.length) return;
  const users = await listCol(env, 'users'), byId = Object.fromEntries(users.map(u => [u.id, u]));
  const max = Math.max(...novos.map(d => +d._c || 0)); await setDoc(env, 'bot/estado', { last: Math.max(max, est.last) });
  for (const dest of users.filter(u => u.tgChat)) {
    const deOutros = novos.filter(d => d._por && d._por !== dest.id && !d.recId);
    if (!deOutros.length) continue;
    const grupos = {}; deOutros.forEach(d => (grupos[d._por] = grupos[d._por] || []).push(d));
    for (const [por, L] of Object.entries(grupos)) {
      const nome = ((byId[por]?.nome || 'Alguém') + '').split(' ')[0];
      const linhas = L.slice(0, 8).map(d => `${d.c === 'rec' ? '💵' : d.c === 'citems' ? '💳' : '🧾'} ${h(d.desc)} — <b>${brl(d.valor)}</b>${d.c === 'citems' ? (d.n > 1 ? ` em ${d.n}x` : '') + ' · ' + h(d.tipo || '') : ' · ' + h(d.cat || '')}${d.status === 'A pagar' ? ' · ⏳ a pagar' : ''}${d.anexos?.length ? ' 📎' : ''}`);
      await send(env, dest.tgChat, `🔔 <b>${h(nome)} lançou${L.length > 1 ? ' ' + L.length + ' itens' : ''}:</b>\n${linhas.join('\n')}${L.length > 8 ? `\n… e mais ${L.length - 8}` : ''}`, [[{ text: '📱 Abrir app', url: env.APP_URL || 'https://telegram.org' }]]);
    }
  }
}
async function lembretes(env) {
  const users = (await listCol(env, 'users')).filter(u => u.tgChat); if (!users.length) return;
  const v = await vencimentos(env, 3); if (!v.txt) return;
  for (const u of users) await send(env, u.tgChat, '☀️ <b>Bom dia! Contas para ficar de olho:</b>\n\n' + v.txt, v.kb);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/tg' && req.method === 'POST') {
      if (req.headers.get('x-telegram-bot-api-secret-token') !== await sha(env.TELEGRAM_TOKEN)) return new Response('forbidden', { status: 403 });
      const up = await req.json();
      try { if (up.message) await onMessage(env, up.message); else if (up.callback_query) await onCallback(env, up.callback_query); }
      catch (e) { const chat = up.message?.chat?.id || up.callback_query?.message?.chat?.id; if (chat) await send(env, chat, '⚠️ Erro: ' + h(e.message).slice(0, 300)); }
      return new Response('ok');
    }
    if (url.pathname === '/ai') { if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS }); if (req.method === 'POST') return iaApp(req, env); }
    if (url.pathname === '/registrar') { await setDoc(env, 'bot/url', { url: url.origin, em: Date.now() }); return new Response('ok'); }
    return new Response('🤖 Bot do Orçamento da Família no ar.');
  },
  async scheduled(evt, env, ctx) {
    if (evt.cron === '0 12 * * *') ctx.waitUntil(lembretes(env)); else ctx.waitUntil(avisar(env));
  }
};
