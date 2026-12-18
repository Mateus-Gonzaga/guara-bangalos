// Reserva completa, conta de hóspede e ações da Gestão.
// Tudo é gravado no servidor (api/api.py), que também envia os e-mails.

// ---------- sessão (hóspede ou pousada) ----------
const sessao = () => JSON.parse(sessionStorage.getItem('tg_sessao') || localStorage.getItem('tg_sessao') || 'null');
function entrarComo(s, lembrar) {
  sessionStorage.setItem('tg_sessao', JSON.stringify(s));
  if (lembrar) localStorage.setItem('tg_sessao', JSON.stringify(s));
}
async function sair() {
  const adm = ehAdmin();
  try { await api('/api/sair', { metodo: 'POST' }); } catch (e) { /* já saiu */ }
  sessionStorage.removeItem('tg_sessao'); localStorage.removeItem('tg_sessao');
  await carregarDados(); location.hash = adm ? '#/login' : '#/'; render();
}
window.sair = sair;
const ehAdmin = () => sessao()?.tipo === 'admin';
const hospedeAtual = () => sessao()?.tipo === 'hospede' ? db._d.hospede || null : null;
// depois de entrar/sair/agir: busca os dados de novo e vai para a página
async function irPara(destinoHash) {
  await carregarDados();
  if (location.hash === destinoHash) render(); else location.hash = destinoHash;
}
// mostra o erro do servidor no campo certo (quando ele diz qual é) ou numa caixa
function erroServidor(f, e, caixa) {
  if (e.campo && f?.elements?.[e.campo]) return erroCampo(f, e.campo, e.message);
  const out = caixa ? $(caixa) : null;
  if (out) out.innerHTML = `<p class="aviso erro">${esc(e.message)}</p>`; else alert(e.message);
}
// trava o botão enquanto espera o servidor
async function ocupado_(f, fn) {
  const b = f?.querySelector('button:not([type=button])'); if (b) { if (b.disabled) return; b.disabled = true; b.classList.add('carregando'); }
  try { return await fn(); } finally { if (b) { b.disabled = false; b.classList.remove('carregando'); } }
}

const soDig = s => String(s).replace(/\D/g, '');
function cpfValido(c) {
  c = soDig(c); if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  for (const t of [9, 10]) {
    let s = 0; for (let i = 0; i < t; i++) s += +c[i] * (t + 1 - i);
    if ((s * 10 % 11) % 10 !== +c[t]) return false;
  }
  return true;
}
const fmtCPF = c => soDig(c).replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
const uid = p => p + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();

function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.classList.add('on'), 10);
  setTimeout(() => { t.classList.remove('on'); setTimeout(() => t.remove(), 400); }, 3500);
}
const STATUS = { aguardando: 'Aguardando pagamento', comprovante: 'Comprovante enviado', confirmada: 'Confirmada', cancelada: 'Cancelada' };
const selo = s => `<span class="status st-${s}">${STATUS[s] || s}</span>`;
const linhaReserva = r => { const u = unidade(r.unidade) || { nome: r.unidade_nome || 'Unidade' }; return `${u.nome} · ${dBR(r.entrada)} a ${dBR(r.saida)} · ${r.adultos} adulto(s)${r.criancas ? `, ${r.criancas} criança(s)` : ''} · total ${fmt(r.total)}`; };

// ---------- regras do original ----------
// "Mínimo de duas diárias. Em feriados prolongados somente serão aceitas reservas para todo o período."
// feriados prolongados editáveis na Gestão (Editar site > Preços)
const PROLONGADOS_ = () => CMS.feriados;
function regraPeriodo(ent, sai) {
  if (noites(ent, sai).length < (+CMS.precos.minNoites || 1)) return `Mínimo de ${CMS.precos.minNoites} diárias.`;
  for (const [a, b, nome] of PROLONGADOS_()) {
    const fimSaida = somaDia(b, 1);
    if (ent <= b && sai > a && (ent > a || sai < fimSaida)) return `Feriado prolongado (${nome}): somente reservas para todo o período, de ${dBR(a)} a ${dBR(fimSaida)}.`;
  }
  return '';
}

// ---------- Reservas: unidade → datas → hóspedes (uma coisa por vez, com prévia ao vivo) ----------
let cal = { u: null, mes: null, ent: null, sai: null, msg: '', ad: 2, cr: 0, bb: 0 };
const MESES_LONGOS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const primeiroDoMes = iso => iso.slice(0, 8) + '01';
const somaMes = (iso, n) => { const d = new Date(iso.slice(0, 7) + '-01T12:00'); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 10); };
const curto = v => 'R$ ' + Math.round(v).toLocaleString('pt-BR');

function estadoDia(u, d) {
  if (d < hoje()) return 'passado';
  const antes = diaOcupado(u.id, somaDia(d, -1)), noite = diaOcupado(u.id, d);
  if (noite && antes) return 'ocupado';
  if (noite) return 'so-saida';
  return 'livre';
}
function mesHTML(u, ini) {
  const dt = new Date(ini + 'T12:00'), ano = dt.getFullYear(), m = dt.getMonth();
  const vazios = new Date(ano, m, 1).getDay(), dias = new Date(ano, m + 1, 0).getDate();
  let cel = '<span></span>'.repeat(vazios);
  for (let n = 1; n <= dias; n++) {
    const d = `${ano}-${String(m + 1).padStart(2, '0')}-${String(n).padStart(2, '0')}`;
    const st = estadoDia(u, d), di = diaria(d, u);
    const cls = [st, 'p-' + (di.tipo.startsWith('Semana') ? 'normal' : di.tipo.startsWith('Fim de semana') ? 'fds' : 'alta')];
    if (d === hoje()) cls.push('hoje');
    if (cal.ent === d) cls.push('ini');
    if (cal.sai === d) cls.push('fim');
    if (cal.ent && cal.sai && d > cal.ent && d < cal.sai) cls.push('meio');
    const dis = st === 'passado' || st === 'ocupado';
    const rot = `${n} de ${MESES_LONGOS[m]}, ${st === 'ocupado' ? 'ocupado' : st === 'so-saida' ? 'só para saída' : st === 'passado' ? 'data passada' : `${di.tipo.toLowerCase()}, ${fmt(di.v)}`}`;
    cel += `<button type="button" data-d="${d}" class="${cls.join(' ')}" ${dis ? 'disabled' : `onclick="escolherDia('${d}')"`} aria-label="${rot}" aria-pressed="${cal.ent === d || cal.sai === d}"><b>${n}</b><small>${st === 'livre' ? (di.cheio ? `<s>${di.cheio}</s>${Math.round(di.v)}` : Math.round(di.v)) : st === 'so-saida' ? 'saída' : st === 'ocupado' ? 'ocupado' : ''}</small></button>`;
  }
  return `<div class="cal-mes"><h3>${MESES_LONGOS[m]} <span>${ano}</span></h3><div class="cal-sem" aria-hidden="true">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(x => `<span>${x}</span>`).join('')}</div><div class="cal-dias">${cel}</div></div>`;
}
window.escolherDia = d => {
  const u = unidade(cal.u);
  cal.msg = '';
  if (!cal.ent || cal.sai || d <= cal.ent) {
    if (estadoDia(u, d) !== 'livre') cal.msg = 'Nesse dia só dá para fazer check-out. Escolha outro dia para a entrada.';
    else { cal.ent = d; cal.sai = null; }
  } else if (ocupado(u.id, cal.ent, d)) {
    cal.msg = 'Há noites ocupadas no meio. Escolha uma saída antes da primeira data ocupada.';
  } else {
    const regra = regraPeriodo(cal.ent, d);
    if (regra) cal.msg = regra; else cal.sai = d;
  }
  redesenharCal();
};
window.trocarUnidade = id => { const manter = cal.ent && cal.sai && !ocupado(+id, cal.ent, cal.sai); cal = { ...cal, u: +id, msg: '', ...(manter ? {} : { ent: null, sai: null }) }; redesenharCal(); };
window.trocarMes = n => { const novo = somaMes(cal.mes, n); if (novo >= primeiroDoMes(hoje())) { cal.mes = novo; redesenharCal(); } };
window.limparCal = () => { cal = { ...cal, ent: null, sai: null, msg: '' }; redesenharCal(); };
window.hospedes = (k, d) => {
  const u = unidade(cal.u), lim = { ad: [1, u.capacidade], cr: [0, u.capacidade], bb: [0, 3] }[k];
  cal[k] = Math.min(lim[1], Math.max(lim[0], cal[k] + d));
  if (cal.ad + cal.cr > u.capacidade) cal[k] -= d;
  redesenharCal();
};
function redesenharCal() { const el = $('#reserva-app'); if (el) { el.outerHTML = reservaHTML(); sincronizarEndereco(); } }
// grava a escolha atual no endereço (sem recarregar): voltar, atualizar ou compartilhar o link mantém tudo igual
function sincronizarEndereco() {
  if (!/^#\/reservas/.test(location.hash)) return;
  const p = { unidade: cal.u, adultos: cal.ad, criancas: cal.cr, bebe: cal.bb, ...(cal.ent && cal.sai ? { entrada: cal.ent, saida: cal.sai } : {}) };
  const novo = '#/reservas?' + new URLSearchParams(p);
  if (location.hash !== novo) history.replaceState(null, '', location.pathname + location.search + novo);
  cal.busca = novo;
}
const cabe = x => cal.ad + cal.cr <= +x.capacidade;

// prévia ao vivo: com a entrada marcada, passar o mouse pinta o período e mostra noites e total
document.addEventListener('mouseover', e => {
  const b = e.target.closest('#reserva-app .cal-dias button');
  const prev = document.querySelector('.cal-previa');
  document.querySelectorAll('.cal-dias .previa').forEach(x => x.classList.remove('previa'));
  if (!b || !cal.ent || cal.sai || b.disabled || b.dataset.d <= cal.ent) { if (prev) prev.textContent = cal.ent && !cal.sai ? 'Agora clique no dia da saída' : ''; return; }
  const u = unidade(cal.u), d = b.dataset.d;
  if (ocupado(u.id, cal.ent, d)) { if (prev) prev.textContent = 'Há noites ocupadas nesse período'; return; }
  document.querySelectorAll('.cal-dias button').forEach(x => { if (x.dataset.d > cal.ent && x.dataset.d <= d) x.classList.add('previa'); });
  const o = orcamento(u, cal.ent, d, cal.ad, cal.cr);
  if (prev) prev.textContent = `${o.ns.length} ${o.ns.length > 1 ? 'noites' : 'noite'} · ${fmt(o.total)}`;
});

const passo = () => !cal.ent ? 1 : !cal.sai ? 2 : 3;
const stepper = (k, rot, sub) => `<div class="hosp"><div><b>${rot}</b>${sub ? `<small>${sub}</small>` : ''}</div>
  <div class="hosp-ctrl"><button type="button" onclick="hospedes('${k}',-1)" aria-label="Menos ${rot.toLowerCase()}">−</button><output aria-live="polite">${cal[k]}</output><button type="button" onclick="hospedes('${k}',1)" aria-label="Mais ${rot.toLowerCase()}">+</button></div></div>`;

function reservaHTML() {
  const u = unidade(cal.u), p = passo();
  const livreNoPeriodo = x => !(cal.ent && cal.sai) || !ocupado(x.id, cal.ent, cal.sai);
  let resumo;
  if (p === 3) {
    const o = comCupom(orcamento(u, cal.ent, cal.sai, cal.ad, cal.cr));
    const link = '#/reservar?' + new URLSearchParams({ entrada: cal.ent, saida: cal.sai, adultos: cal.ad, criancas: cal.cr, bebe: cal.bb, unidade: u.id });
    resumo = `<div class="rs-datas"><div><span>Entrada</span><b>${dBR(cal.ent)}</b><small>a partir das 15h</small></div><div><span>Saída</span><b>${dBR(cal.sai)}</b><small>até as 12h</small></div></div>
      <div class="rs-hosp">${stepper('ad', 'Adultos', '')}${stepper('cr', 'Crianças', '1 a 12 anos')}${stepper('bb', 'Bebês', 'até 12 meses, não pagam')}</div>
      <details class="rs-conta"><summary><span>${o.ns.length} noites${o.extras ? `, ${o.extras} pessoa(s) extra` : ''}</span><span>ver detalhes</span></summary><ul>${o.linhas.map(l => `<li><span>${dBR(l.d).slice(0, 5)} · ${l.tipo}</span><span>${l.cheio ? `<s class="preco-alta">${fmt(l.cheio + l.extra)}</s> ` : ''}${fmt(l.v + l.extra)}</span></li>`).join('')}</ul></details>
      ${caixaCupom(o)}
      <div class="rs-total"><span>Total</span>${precoTotal(o)}</div>
      <p class="rs-sinal">${fmt(o.sinal)} na reserva e ${fmt(o.total - o.sinal)} no check-in.</p>
      ${cabe(u) ? `<a class="btn btn-block rs-ir" href="${link}">Continuar reserva</a>` : `<p class="cal-msg" role="alert">${esc(u.nome)} recebe até ${u.capacidade} pessoas (adultos e crianças). Diminua a quantidade ou escolha outra unidade.</p>`}`;
  } else {
    resumo = `<div class="rs-datas vazio"><div class="${p === 1 ? 'agora' : 'ok'}"><span>Entrada</span><b>${cal.ent ? dBR(cal.ent) : 'Escolha no calendário'}</b></div><div class="${p === 2 ? 'agora' : ''}"><span>Saída</span><b>${p === 2 ? 'Escolha no calendário' : '—'}</b></div></div>
      <p class="rs-dica">Mínimo de ${CMS.precos.minNoites} noites. Em feriados prolongados, só o período inteiro.</p>`;
  }
  return `<div id="reserva-app" class="reserva-app">
    <ol class="passos" aria-label="Etapas">${['Escolha a entrada', 'Escolha a saída', 'Hóspedes e total'].map((t, i) => `<li class="${i + 1 === p ? 'atual' : i + 1 < p ? 'feito' : ''}" ${i + 1 === p ? 'aria-current="step"' : ''}><span>${i + 1 < p ? '<i class="fa fa-check"></i>' : i + 1}</span>${t}</li>`).join('')}</ol>
    <div class="rs-unidades" role="radiogroup" aria-label="Unidade">${UN.map(x => `<button type="button" role="radio" aria-checked="${x.id === u.id}" class="rs-un ${x.id === u.id ? 'on' : ''} ${livreNoPeriodo(x) && cabe(x) ? '' : 'indisp'}" onclick="trocarUnidade(${x.id})">
      <img src="${x.fotos[0] || ''}" alt=""><span><b>${esc(x.nome.replace(' (duas suítes)', ''))}</b><small>até ${x.capacidade} pessoas · desde ${curto(aPartirDe(x))}</small>${cal.ent && cal.sai ? `<em>${livreNoPeriodo(x) ? 'Livre nessas datas' : 'Ocupado nessas datas'}</em>` : ''}</span></button>`).join('')}</div>
    <div class="rs-corpo">
      <div class="rs-cal">
        <div class="rs-cal-topo"><button type="button" class="cal-seta" onclick="trocarMes(-1)" aria-label="Meses anteriores" ${cal.mes <= primeiroDoMes(hoje()) ? 'disabled' : ''}><i class="fa fa-chevron-left"></i></button>
          <p class="cal-previa" aria-live="polite">${p === 2 ? 'Agora clique no dia da saída' : ''}</p>
          <button type="button" class="cal-seta" onclick="trocarMes(1)" aria-label="Próximos meses"><i class="fa fa-chevron-right"></i></button></div>
        <div class="rs-meses">${mesHTML(u, cal.mes)}${mesHTML(u, somaMes(cal.mes, 1))}</div>
        <div class="cal-legenda"><span class="lg-txt">Diária em R$ abaixo de cada dia</span><span class="lg-normal">Semana</span><span class="lg-fds">Fim de semana</span><span class="lg-alta">Feriado</span><span class="lg-ocup">Ocupado</span></div>
      </div>
      <aside class="rs-resumo" aria-live="polite">
        <div class="rs-un-topo"><img src="${u.fotos[0] || ''}" alt=""><div><h3>${esc(u.nome)}</h3><p>${esc(u.categoria)}, até ${u.capacidade} pessoas</p></div></div>
        ${cal.msg ? `<p class="cal-msg" role="alert">${cal.msg}</p>` : ''}${resumo}
        ${cal.ent ? '<button type="button" class="cal-limpar" onclick="limparCal()">Limpar datas</button>' : ''}
      </aside>
    </div>
  </div>`;
}

P.reservas = q => {
  const nova = cal.busca !== location.hash; // endereço novo (busca da página inicial, link, voltar)
  if (nova) {
    if (q.unidade && unidade(q.unidade)) cal = { ...cal, u: +q.unidade };
    if (q.adultos) { cal.ad = Math.max(1, +q.adultos || 2); cal.cr = Math.max(0, +q.criancas || 0); cal.bb = Math.max(0, +q.bebe || 0); }
  }
  if (!cal.u || !unidade(cal.u)) cal = { ...cal, u: UN[0].id, ent: null, sai: null };
  if (nova && q.entrada && q.saida && q.saida > q.entrada) {
    const regra = regraPeriodo(q.entrada, q.saida);
    // prefere o chalé do endereço; senão o primeiro livre que comporte todo mundo
    const serve = x => !ocupado(x.id, q.entrada, q.saida) && cabe(x);
    const livre = UN.find(x => x.id === cal.u && serve(x)) || UN.find(serve);
    if (!regra && livre) { cal = { ...cal, u: livre.id, ent: q.entrada, sai: q.saida, msg: '' }; }
    else { cal.ent = null; cal.sai = null; cal.msg = regra || (UN.some(x => !ocupado(x.id, q.entrada, q.saida)) ? `Nenhuma unidade livre nessas datas comporta ${cal.ad + cal.cr} pessoas. Veja outras datas ou fale com a gente.` : 'Nenhuma unidade livre nessas datas. Veja outras datas no calendário.'); }
    cal.mes = primeiroDoMes(q.entrada < hoje() ? hoje() : q.entrada);
  }
  if (nova) { cal.busca = location.hash; setTimeout(sincronizarEndereco); } // grava no endereço o chalé que ficou escolhido
  if (!cal.mes) cal.mes = primeiroDoMes(hoje());
  return banda('Reservas', 'Reservas', 'Escolha a unidade e as datas. O total aparece na hora.') + `<section class="pagina-texto"><div class="container">${reservaHTML()}</div></section>`;
};

// ---------- confirmação da reserva (checkout) ----------
const PIX_TESTE = new Proxy({}, { get: (_, k) => CMS.pix[k] }); // dados editáveis na Gestão
// PIX copia e cola no padrão do Banco Central (BR Code), com valor e identificador da reserva
const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '').toUpperCase().trim();
const emv = (id, v) => id + String(v.length).padStart(2, '0') + v;
function crc16(t) {
  let c = 0xFFFF;
  for (let i = 0; i < t.length; i++) { c ^= t.charCodeAt(i) << 8; for (let j = 0; j < 8; j++) c = c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1; c &= 0xFFFF; }
  return c.toString(16).toUpperCase().padStart(4, '0');
}
function pixCopiaECola(id, valor) {
  const P = CMS.pix, chave = String(P.chave || '').trim();
  const corpo = emv('00', '01') + emv('26', emv('00', 'br.gov.bcb.pix') + emv('01', chave)) + emv('52', '0000') + emv('53', '986')
    + emv('54', (+valor).toFixed(2)) + emv('58', 'BR') + emv('59', semAcento(P.favorecido).slice(0, 25) || 'GUARA BANGALOS')
    + emv('60', semAcento(P.cidade || 'Alto Paraiso').slice(0, 15)) + emv('62', emv('05', String(id).replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***')) + '6304';
  return corpo + crc16(corpo);
}
function qrPix(texto) {
  if (typeof qrcode !== 'function') return '';
  const q = qrcode(0, 'M'); q.addData(texto); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

P.reservar = q => {
  const u = unidade(q.unidade);
  if (!u || !q.entrada || !q.saida) { location.hash = '#/reservas'; return ''; }
  const regra = regraPeriodo(q.entrada, q.saida);
  if (regra || ocupado(u.id, q.entrada, q.saida)) return banda('Reservas') + `<section class="page-body"><div class="container"><div class="alert-danger">${regra || 'Período não disponível.'}</div><a class="btn" href="#/reservas">Voltar</a></div></section>`;
  const h = hospedeAtual();
  const o = comCupom(orcamento(u, q.entrada, q.saida, q.adultos, q.criancas));
  const voltar = encodeURIComponent(location.hash);
  const dados = h ? `<form id="dados" class="checkout-box" onsubmit="event.preventDefault();confirmarReserva(this)">
      <div class="checkout-title"><h3>Seus dados</h3></div>
      <div class="pad">
      <label>Nome completo<input name="nome" value="${esc(h.nome)}" required></label>
      <div class="linha"><label>CPF<input value="${fmtCPF(h.cpf)}" disabled></label><label>Celular<input name="celular" value="${esc(h.celular)}" required></label></div>
      <label>E-mail<input value="${esc(h.email)}" disabled></label>
      <div class="linha"><label>Horário previsto de chegada<input type="time" name="chegada" min="15:00" value="15:00"></label>
        <label>Forma de pagamento<select name="pagamento"><option>PIX</option><option>TED</option><option>Transferência bancária</option></select></label></div>
      <label>Observações<textarea name="obs" rows="3"></textarea></label>
      <label class="check"><input type="checkbox" required> Li e aceito a&nbsp;<a href="#/politica" target="_blank">política de cancelamento</a></label>
      <button class="btn btn-block">Confirmar reserva</button></div></form>`
    : `<div id="dados" class="checkout-box"><div class="checkout-title"><h3>Identificação</h3></div><div class="pad">
      <p>Para concluir a reserva, entre na sua conta ou crie um cadastro.</p>
      <form class="login" style="margin:0;max-width:none" onsubmit="event.preventDefault();entrar(this,'${voltar}')">
        <label>E-mail ou CPF <span class="star">*</span><input name="usuario" required></label>
        <label>Senha <span class="star">*</span><input type="password" name="senha" required></label>
        <button class="btn btn-block">Acessar</button><div id="ret-login"></div></form>
      ${blocoGoogle(decodeURIComponent(voltar))}
      <p style="margin-top:14px">Não possui uma conta? <a href="#/cadastro?volta=${voltar}">Cadastre-se</a></p></div></div>`;
  return banda('Reservas') + `<section class="page-body layout-confirmacaoreserva"><div class="container"><div class="checkout">
    ${dados}
    <div id="resumo" class="checkout-box"><div class="checkout-title"><h3>Resumo</h3></div><div class="pad">
      <div class="res-unidade"><img src="${u.fotos[0]}" alt=""><div><b>${u.nome}</b><br><small>${u.categoria}</small></div></div>
      <div class="kv"><span>Entrada</span><b>${dBR(q.entrada)} (a partir das 15h)</b></div>
      <div class="kv"><span>Saída</span><b>${dBR(q.saida)} (até às 12h)</b></div>
      <div class="kv"><span>Hóspedes</span><b>${q.adultos} adulto(s), ${q.criancas} criança(s), ${q.bebe || 0} bebê(s)</b></div>
      <ul class="diarias">${o.linhas.map(l => `<li><span>${dBR(l.d)} · ${l.tipo}</span><span>${l.cheio ? `<s class="preco-alta">${fmt(l.cheio + l.extra)}</s> ` : ''}${fmt(l.v + l.extra)}</span></li>`).join('')}</ul>
      ${caixaCupom(o)}
      <div class="total"><span>Valor Total:</span>${precoTotal(o)}</div>
      <div id="pagamento"><h4><i class="fa fa-qrcode"></i> Pagamento</h4>
        <p>Pagamento de <b>50% (${fmt(o.sinal)})</b> na data da reserva e <b>50% (${fmt(o.total - o.sinal)})</b> no check-in, via PIX, TED ou transferência bancária.</p>
        <p class="peq">Os dados para pagamento aparecem após confirmar a reserva.</p></div>
    </div></div>
  </div></div></section>`;
};

window.confirmarReserva = f => ocupado_(f, async () => {
  const q = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1]));
  const u = unidade(q.unidade), h = hospedeAtual();
  if (!h) return;
  const o = orcamento(u, q.entrada, q.saida, q.adultos, q.criancas);
  const d = Object.fromEntries(new FormData(f));
  if (cupomAplicado && !cupomForaDaData()) d.cupom = cupomAplicado.codigo;
  try {
    const r = await api('/api/reservas', { metodo: 'POST', dados: {
      unidade: u.id, entrada: q.entrada, saida: q.saida, adultos: +q.adultos, criancas: +q.criancas, bebe: +(q.bebe || 0),
      total: o.total, sinal: o.sinal, nome: d.nome, celular: d.celular, chegada: d.chegada, pagamento: d.pagamento, obs: d.obs, cupom: d.cupom } });
    cupomAplicado = null;
    toast('Pré-reserva feita! Enviamos os detalhes para o seu e-mail.');
    await irPara('#/confirmacao/' + r.id);
  } catch (e) { alert(e.message); if (e.status === 409) atualizar(); }
});

P.confirmacao = id => {
  const r = db.get('reservas').find(x => x.id === id);
  const h = hospedeAtual();
  if (!h && !ehAdmin()) return irParaLogin();
  if (!r || !(ehAdmin() || r.hospede === h.id)) return P['404']();
  const u = unidade(r.unidade);
  const msg = encodeURIComponent(`Olá! Segue o comprovante da pré-reserva ${r.id}: ${u.nome}, ${dBR(r.entrada)} a ${dBR(r.saida)}.`);
  const pagar = r.status === 'aguardando' ? `
    <div id="pagamento" class="pix"><h4><i class="fa fa-qrcode"></i> Pague o sinal de ${fmt(r.sinal)} via PIX</h4>
      <div class="pix-grid"><div class="qr" role="img" aria-label="QR Code PIX do sinal">${qrPix(pixCopiaECola(r.id, r.sinal))}</div>
      <div><p><b>Chave PIX:</b> ${PIX_TESTE.chave}<br><b>Favorecido:</b> ${PIX_TESTE.favorecido}</p>
        <label>PIX copia e cola<textarea readonly rows="3" onclick="this.select()">${pixCopiaECola(r.id, r.sinal)}</textarea></label>
        <button class="btn btn-sm" onclick="navigator.clipboard.writeText(this.previousElementSibling.querySelector('textarea').value);toast('Código copiado')">Copiar código</button>
        <p class="peq">Ou TED/transferência: ${PIX_TESTE.banco} · Ag. ${PIX_TESTE.agencia} · C/C ${PIX_TESTE.conta}</p></div></div>
      <hr><h4>Enviar comprovante</h4>
      <form onsubmit="event.preventDefault();enviarComprovante('${r.id}',this)"><input type="file" name="arq" accept="image/*,application/pdf" required> <button class="btn btn-sm">Enviar</button></form>
      <p class="peq">Ou envie pelo <a target="_blank" href="https://wa.me/${esc(CMS.contato.whatsapp)}?text=${msg}">WhatsApp</a>.</p>
      </div>` : '';
  return banda('Reservas') + `<section class="page-body"><div class="container" style="max-width:760px">
    <div class="checkout-title"><h3>Reserva ${r.id}</h3></div>
    <div class="checkout-box pad"><p>${selo(r.status)}</p><p><b>${linhaReserva(r)}</b></p>
      <p>Sinal (50%): ${fmt(r.sinal)} · Restante no check-in: ${fmt(r.total - r.sinal)}</p>
      ${r.comprovante ? `<p>Comprovante: ${esc(r.comprovante.nome)} (${new Date(r.comprovante.data).toLocaleString('pt-BR')})</p>` : ''}
      ${pagar}
      <p style="margin-top:16px"><a class="btn" href="#/minhas-reservas">Minhas reservas</a></p></div>
  </div></section>`;
};
// QR ilustrativo (não é um PIX válido)
function qrFake(seed) {
  let s = 0; for (const c of seed) s = (s * 31 + c.charCodeAt(0)) >>> 0;
  let cel = ''; const n = 21;
  for (let i = 0; i < n * n; i++) {
    const x = i % n, y = Math.floor(i / n);
    const canto = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
    let on;
    if (canto) { const cx = x > 13 ? x - 14 : x, cy = y > 13 ? y - 14 : y; on = cx === 0 || cy === 0 || cx === 6 || cy === 6 || (cx > 1 && cx < 5 && cy > 1 && cy < 5); }
    else { s = (s * 1103515245 + 12345) >>> 0; on = (s >> 16) & 1; }
    if (on) cel += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  }
  return `<svg viewBox="-1 -1 23 23" width="150" height="150"><rect x="-1" y="-1" width="23" height="23" fill="#fff"/><g fill="#000">${cel}</g></svg>`;
}
window.enviarComprovante = (id, f) => ocupado_(f, async () => {
  const arq = f.arq.files[0]; if (!arq) return;
  if (arq.size > 6 * 1024 * 1024) return alert('Arquivo muito grande (máximo 6 MB).');
  try {
    await api(`/api/reservas/${id}/comprovante`, { metodo: 'POST', arquivo: arq, cabecalhos: { 'X-Arquivo': encodeURIComponent(arq.name) } });
    toast('Comprovante enviado. Vamos conferir e confirmar sua reserva.');
    await atualizar();
  } catch (e) { alert(e.message); }
});

// ---------- cadastro, login e recuperação de senha ----------
// Layout igual ao original (Joomla + motor de reservas), com melhorias marcadas como "melhoria".

// volta para a página onde a pessoa estava depois de entrar (melhoria)
const irParaLogin = () => { location.hash = '#/login?volta=' + encodeURIComponent(location.hash); return ''; };
const destino = (volta, padrao) => volta ? decodeURIComponent(volta) : padrao;

// campo de senha com olho e aviso de Caps Lock (melhoria)
const campoSenha = (name, extra = '') => `<div class="senha-wrap"><span class="addon-ic"><i class="fa fa-key"></i></span>
  <input type="password" name="${name}" ${extra} onkeyup="capsLock(event,this)" onkeydown="capsLock(event,this)">
  <button type="button" class="olho" aria-label="Mostrar senha" onclick="olho(this)"><i class="far fa-eye"></i></button></div>
  <small class="caps">Caps Lock está ligado</small>`;
window.olho = b => {
  const i = b.parentNode.querySelector('input'), ver = i.type === 'password';
  i.type = ver ? 'text' : 'password';
  b.innerHTML = `<i class="far fa-eye${ver ? '-slash' : ''}"></i>`; b.setAttribute('aria-label', ver ? 'Ocultar senha' : 'Mostrar senha');
};
window.capsLock = (e, el) => { if (e.getModifierState) el.closest('label').classList.toggle('caps-on', e.getModifierState('CapsLock')); };

// máscaras (melhoria)
window.mascaraCPF = el => { el.value = soDig(el.value).slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2'); };
window.mascaraCel = el => {
  const d = soDig(el.value).slice(0, 11);
  el.value = d.length > 10 ? d.replace(/(\d{2})(\d{5})(\d{0,4})/, '($1) $2-$3') : d.replace(/(\d{2})(\d{0,4})(\d{0,4})/, (m, a, b, c) => `(${a}) ${b}${c ? '-' + c : ''}`).replace(/\D+$/, '');
};
// força da senha (melhoria)
function forca(s) {
  let p = 0; if (s.length >= 8) p++; if (s.length >= 12) p++; if (/[a-z]/.test(s) && /[A-Z]/.test(s)) p++; if (/\d/.test(s)) p++; if (/[^A-Za-z0-9]/.test(s)) p++;
  return s.length < 6 ? 0 : Math.min(4, Math.max(1, p));
}
window.medirSenha = el => {
  const n = forca(el.value), m = el.closest('form').querySelector('.forca');
  m.dataset.n = el.value ? n : ''; m.querySelector('span').textContent = el.value ? ['Muito curta', 'Fraca', 'Razoável', 'Boa', 'Forte'][n] : '';
};

// erro embaixo de cada campo (melhoria)
function erroCampo(f, nome, msg) {
  const el = f.elements[nome], lab = el.closest('label');
  lab.classList.add('invalido'); lab.querySelector('.msg-erro')?.remove();
  lab.insertAdjacentHTML('beforeend', `<small class="msg-erro">${msg}</small>`);
}
const limparErros = f => f.querySelectorAll('.invalido').forEach(l => { l.classList.remove('invalido'); l.querySelector('.msg-erro')?.remove(); });

// ----- Login (igual ao original: usuário, senha com chave, lembrar-me, Acessar, links) -----
P.login = q => {
  if (ehAdmin()) { location.hash = destino(q.volta, '#/gestao'); return ''; }
  if (hospedeAtual()) { location.hash = destino(q.volta, '#/minhas-reservas'); return ''; }
  if (q.view === 'reset') return P.recuperar(q);
  if (q.view === 'codigo') return P.loginCodigo(q);
  const v = q.volta ? `&volta=${encodeURIComponent(q.volta)}` : '';
  return `<section class="login-unico"><form class="adm-card" onsubmit="event.preventDefault();entrar(this,'${esc(q.volta || '')}')" novalidate>
    <img src="${urlMidia(CMS.marca.logoDestaque)}" alt="" class="logo-pedra"><strong class="adm-marca">Guará Bangalôs</strong>
    <h1>Entrar</h1><p class="peq">Hóspedes e equipe da pousada usam o mesmo acesso.</p>
    <label>E-mail, CPF ou usuário<input name="usuario" required autocomplete="username"></label>
    <label>Senha${campoSenha('senha', 'required autocomplete="current-password"')}</label>
    <label class="check"><input type="checkbox" name="lembrar"> Manter conectado</label>
    <button class="btn btn-block">Entrar</button><div id="ret-login"></div>
    <a class="btn-codigo" href="#/login?view=codigo${v}"><i class="far fa-envelope"></i> Entrar com código por e-mail</a>
    ${blocoGoogle(q.volta)}
    <div class="login-links"><a href="#/login?view=reset">Esqueceu sua senha?</a><a href="#/cadastro${q.volta ? '?volta=' + encodeURIComponent(q.volta) : ''}">Criar conta de hóspede</a></div>
    <a class="voltar-site" href="#/">← Voltar ao site</a>
  </form></section>`;
};

// ---------- Entrar / cadastrar com Google (Google Identity Services) ----------
let GOOGLE_ID = null;
const googlePronto = api('/api/saude').then(s => { GOOGLE_ID = s.google || ''; }).catch(() => { GOOGLE_ID = ''; });
const blocoGoogle = volta => `<div class="google-entrar" data-volta="${esc(volta || '')}" hidden><span class="ou">ou</span><div class="g-btn"></div><p class="ret-google" role="alert"></p></div>`;
function carregarGoogle() {
  return window.google?.accounts?.id ? Promise.resolve() : new Promise((ok, erro) => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = ok; s.onerror = erro; document.head.appendChild(s);
  });
}
async function montarGoogle() {
  const caixas = document.querySelectorAll('.google-entrar'); if (!caixas.length) return;
  await googlePronto; if (!GOOGLE_ID) return;
  try { await carregarGoogle(); } catch (e) { return; }
  google.accounts.id.initialize({ client_id: GOOGLE_ID, callback: entrarGoogle, ux_mode: 'popup', locale: 'pt-BR' });
  caixas.forEach(cx => {
    cx.hidden = false;
    const larg = Math.min(400, Math.max(220, cx.clientWidth || 320));
    google.accounts.id.renderButton(cx.querySelector('.g-btn'), { theme: 'outline', size: 'large', text: cx.closest('.cadastro') ? 'signup_with' : 'continue_with', shape: 'rectangular', width: larg, locale: 'pt-BR' });
  });
}
window.montarGoogle = montarGoogle;
async function entrarGoogle(resp) {
  const cx = document.querySelector('.google-entrar'), volta = cx?.dataset.volta || '', out = cx?.querySelector('.ret-google');
  try {
    const r = await api('/api/login-google', { metodo: 'POST', dados: { credencial: resp.credential, lembrar: true } });
    entrarComo({ tipo: r.tipo, token: r.token }, true);
    if (r.completar) { toast('Falta pouco: complete seu CPF e celular.'); return irPara('#/meus-dados?completar=1' + (volta ? '&volta=' + encodeURIComponent(volta) : '')); }
    await irPara(destino(volta, r.tipo === 'admin' ? '#/gestao' : '#/minhas-reservas'));
  } catch (e) { if (out) out.textContent = e.message; else alert(e.message); }
}

// o servidor bloqueia depois de 5 tentativas erradas por 5 minutos
window.entrar = (f, volta) => ocupado_(f, async () => {
  const { usuario = '', senha = '', lembrar } = Object.fromEntries(new FormData(f));
  const out = f.querySelector('#ret-login') || $('#ret-login');
  limparErros(f); out.innerHTML = '';
  if (!usuario.trim()) return erroCampo(f, 'usuario', 'Informe seu e-mail ou CPF.');
  if (!senha) return erroCampo(f, 'senha', 'Informe sua senha.');
  try {
    const r = await api('/api/login', { metodo: 'POST', dados: { usuario, senha, lembrar: !!lembrar } });
    entrarComo({ tipo: r.tipo, token: r.token }, lembrar);
    await irPara(destino(volta, r.tipo === 'admin' ? '#/gestao' : '#/minhas-reservas'));
  } catch (e) { out.innerHTML = `<p class="aviso erro">${esc(e.message)}</p>`; }
});

// ----- Entrar com código por e-mail, sem senha (melhoria) -----
P.loginCodigo = q => `<section class="login-unico"><div class="adm-card login-passo"><img src="${urlMidia(CMS.marca.logoDestaque)}" alt="" class="logo-pedra"><strong class="adm-marca">Guará Bangalôs</strong><h1>Entrar com código</h1>
  ${q.email === undefined ? `<p>Informe o e-mail da sua conta. Enviaremos um código de 6 dígitos para você entrar sem senha.</p>
  <form onsubmit="event.preventDefault();pedirCodigoLogin(this,'${esc(q.volta || '')}')"><label>Endereço de e-mail <span class="star">*</span><input type="email" name="email" required></label>
    <button class="btn">Enviar código</button></form>`
  : `<p>Enviamos um código para <b>${esc(q.email)}</b>. Ele vale por 10 minutos.</p>
  <form onsubmit="event.preventDefault();entrarComCodigo(this,'${esc(q.volta || '')}')"><input type="hidden" name="email" value="${esc(q.email)}">
    <label>Código <span class="star">*</span><input name="codigo" inputmode="numeric" maxlength="6" required autocomplete="one-time-code" class="codigo"></label>
    <button class="btn">Entrar</button></form>`}
  <div id="ret-rec"></div><a class="voltar-site" href="#/login">← Entrar com senha</a></div></section>`;
window.pedirCodigoLogin = (f, volta) => ocupado_(f, async () => {
  const email = f.email.value.trim().toLowerCase();
  try { await api('/api/codigo-login', { metodo: 'POST', dados: { email } }); }
  catch (e) { return $('#ret-rec').innerHTML = `<p class="aviso erro">${esc(e.message)}</p>`; }
  // a resposta é a mesma exista ou não a conta (não revela quem é cliente)
  location.hash = '#/login?' + new URLSearchParams({ view: 'codigo', email, ...(volta ? { volta: decodeURIComponent(volta) } : {}) });
});
window.entrarComCodigo = (f, volta) => ocupado_(f, async () => {
  const d = Object.fromEntries(new FormData(f));
  try {
    const r = await api('/api/entrar-codigo', { metodo: 'POST', dados: { email: d.email, codigo: d.codigo } });
    entrarComo({ tipo: r.tipo, token: r.token });
    await irPara(destino(volta, '#/minhas-reservas'));
  } catch (e) { $('#ret-rec').innerHTML = `<p class="aviso erro">${esc(e.message)}</p>`; }
});

// ----- Cadastro (igual ao original: "Crie sua conta", campos na largura toda, Enviar) -----
const ESTADOS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
P.cadastro = q => `<section class="page-body"><div class="container"><div class="cadastro">
  <h1 class="art-title">Crie sua conta</h1>
  <p class="sub-cad">Preencha todos os dados e depois acesse com seu e-mail e senha para efetivar sua pré-reserva.</p>
  ${blocoGoogle(q.volta)}
  <form onsubmit="event.preventDefault();cadastrar(this,'${esc(q.volta || '')}')" novalidate>
    <label>Nome completo:<input name="nome" required autocomplete="name"></label>
    <label>CPF:<input name="cpf" required inputmode="numeric" placeholder="000.000.000-00" oninput="mascaraCPF(this)"></label>
    <label>Celular:<input type="tel" name="celular" required placeholder="(61) 99999-9999" oninput="mascaraCel(this)" autocomplete="tel"></label>
    <label>E-mail:<input type="email" name="email" required autocomplete="email"></label>
    <label>Sua senha:${campoSenha('senha', 'required minlength="6" autocomplete="new-password" oninput="medirSenha(this)"')}
      <div class="forca" data-n=""><i></i><i></i><i></i><i></i><span></span></div></label>
    <label>Confirme a senha:${campoSenha('conf', 'required autocomplete="new-password"')}</label>
    <label class="estado">Estado:<select name="estado"><option value="">Selecione...</option>${ESTADOS.map(e => `<option>${e}</option>`).join('')}</select></label>
    <button class="btn">Enviar</button><div id="ret-cad"></div>
  </form>
  <p class="ja-tenho">Já tem cadastro? <a href="#/login${q.volta ? '?volta=' + encodeURIComponent(q.volta) : ''}">Entrar</a></p>
</div></div></section>`;
window.cadastrar = (f, volta) => ocupado_(f, async () => {
  const d = Object.fromEntries(new FormData(f));
  limparErros(f); let ok = true;
  const erro = (c, m) => { erroCampo(f, c, m); ok = false; };
  if (d.nome.trim().split(/\s+/).length < 2) erro('nome', 'Informe nome e sobrenome.');
  if (!cpfValido(d.cpf)) erro('cpf', 'CPF inválido.');
  if (soDig(d.celular).length < 10) erro('celular', 'Celular incompleto.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) erro('email', 'E-mail inválido.');
  if (d.senha.length < 6) erro('senha', 'A senha precisa ter pelo menos 6 caracteres.');
  if (d.senha !== d.conf) erro('conf', 'As senhas não conferem.');
  if (!ok) { f.querySelector('.invalido input')?.focus(); return; }
  try {
    const r = await api('/api/cadastro', { metodo: 'POST', dados: { nome: d.nome, cpf: d.cpf, celular: d.celular, email: d.email, estado: d.estado, senha: d.senha } });
    entrarComo({ tipo: r.tipo, token: r.token });
    toast('Conta criada!');
    await irPara(destino(volta, '#/minhas-reservas'));
  } catch (e) { erroServidor(f, e, '#ret-cad'); }
});

// ----- Esqueceu a senha (igual ao original: texto + e-mail + Enviar; depois código e nova senha) -----
P.recuperar = q => `<section class="login-unico"><div class="adm-card login-passo"><img src="${urlMidia(CMS.marca.logoDestaque)}" alt="" class="logo-pedra"><strong class="adm-marca">Guará Bangalôs</strong><h1>Redefinir senha</h1>
  ${q.codigo === undefined ? `<p>Informe o endereço de e-mail para sua conta. Um código de verificação será enviado a você. Uma vez recebido o código, você poderá escolher uma nova senha para sua conta.</p>
  <form onsubmit="event.preventDefault();pedirCodigo(this)"><label>Endereço de e-mail <span class="star">*</span><input type="email" name="email" required></label>
    <button class="btn">Enviar</button></form>`
  : `<p>Um e-mail foi enviado para sua conta com o código de verificação. Digite o código e escolha a nova senha.</p>
  <form onsubmit="event.preventDefault();trocarSenha(this)" novalidate><input type="hidden" name="email" value="${esc(q.email || '')}">
    <label>Código de verificação <span class="star">*</span><input name="codigo" inputmode="numeric" maxlength="6" required class="codigo"></label>
    <label>Nova senha <span class="star">*</span>${campoSenha('senha', 'minlength="6" required autocomplete="new-password" oninput="medirSenha(this)"')}
      <div class="forca" data-n=""><i></i><i></i><i></i><i></i><span></span></div></label>
    <button class="btn">Enviar</button></form>`}
  <div id="ret-rec"></div><a class="voltar-site" href="#/login">← Voltar ao login</a></div></section>`;
window.pedirCodigo = f => ocupado_(f, async () => {
  const email = f.email.value.trim().toLowerCase();
  try { await api('/api/recuperar', { metodo: 'POST', dados: { email } }); }
  catch (e) { return $('#ret-rec').innerHTML = `<p class="aviso erro">${esc(e.message)}</p>`; }
  location.hash = '#/login?' + new URLSearchParams({ view: 'reset', codigo: '', email });
});
window.trocarSenha = f => ocupado_(f, async () => {
  const d = Object.fromEntries(new FormData(f));
  limparErros(f);
  if (d.senha.length < 6) return erroCampo(f, 'senha', 'A senha precisa ter pelo menos 6 caracteres.');
  try { await api('/api/redefinir', { metodo: 'POST', dados: { email: d.email, codigo: d.codigo, senha: d.senha } }); }
  catch (e) { return erroServidor(f, e, '#ret-rec'); }
  $('#ret-rec').innerHTML = '<p class="aviso">Senha alterada. <a href="#/login">Entrar agora</a></p>';
});

// ---------- Área do hóspede: cabeçalho com abas (Minhas reservas / Meus dados) ----------
const areaHospede = (h, aba, corpo) => banda('Área do hóspede', 'Área do hóspede') + `<section class="pagina-texto"><div class="container area-h">
  <div class="ah-topo"><div class="ah-ola"><span class="ah-avatar" aria-hidden="true">${esc(h.nome.trim().charAt(0).toUpperCase())}</span><div><b>Olá, ${esc(h.nome.split(' ')[0])}</b><small>${esc(h.email)}</small></div></div>
    <nav class="ah-abas" aria-label="Área do hóspede"><a href="#/minhas-reservas" class="${aba === 'reservas' ? 'on' : ''}"><i class="far fa-calendar-check"></i> Minhas reservas</a><a href="#/meus-dados" class="${aba === 'dados' ? 'on' : ''}"><i class="far fa-user"></i> Meus dados</a><button type="button" onclick="sair()"><i class="fa fa-sign-out-alt"></i> Sair</button></nav></div>
  ${corpo}</div></section>`;
const diasAte = iso => Math.round((new Date(iso + 'T12:00') - new Date(hoje() + 'T12:00')) / 864e5);
const podeCancelar = r => r.status === 'aguardando' || (r.status !== 'cancelada' && diasAte(r.entrada) >= 15);

// ----- Meus dados (melhoria) -----
P['meus-dados'] = q => {
  const h = hospedeAtual(); if (!h) return irParaLogin();
  const falta = !h.cpf || soDig(h.celular).length < 10;
  return areaHospede(h, 'dados', `${falta ? `<p class="aviso completar"><i class="fa fa-info-circle"></i> Para reservar, complete seu <b>CPF</b> e <b>celular</b> e clique em Salvar dados.</p>` : ''}<div class="ah-dados"><section class="ah-caixa"><h2>Dados pessoais</h2>
  <form class="cadastro" onsubmit="event.preventDefault();salvarDados(this)" novalidate>
    <label>Nome completo:<input name="nome" value="${esc(h.nome)}" required></label>
    <label>CPF:${h.cpf ? `<input value="${fmtCPF(h.cpf)}" disabled>` : `<input name="cpf" required inputmode="numeric" placeholder="000.000.000-00" oninput="mascaraCPF(this)">`}</label>
    <label>Celular:<input type="tel" name="celular" value="${esc(h.celular)}" oninput="mascaraCel(this)" required></label>
    <label>E-mail:<input type="email" name="email" value="${esc(h.email)}" required></label>
    <label class="estado">Estado:<select name="estado"><option value="">Selecione...</option>${ESTADOS.map(e => `<option ${e === h.estado ? 'selected' : ''}>${e}</option>`).join('')}</select></label>
    <button class="btn">Salvar dados</button><div id="ret-dados"></div></form></section>
  <section class="ah-caixa"><h2>Alterar senha</h2>
  <form class="cadastro" onsubmit="event.preventDefault();alterarSenha(this)" novalidate>
    ${h.tem_senha === false ? '<p class="peq">Sua conta usa o Google para entrar. Se quiser, crie uma senha para entrar também com e-mail.</p>' : `<label>Senha atual:${campoSenha('atual', 'required autocomplete="current-password"')}</label>`}
    <label>Nova senha:${campoSenha('senha', 'required minlength="6" autocomplete="new-password" oninput="medirSenha(this)"')}<div class="forca" data-n=""><i></i><i></i><i></i><i></i><span></span></div></label>
    <label>Confirme a nova senha:${campoSenha('conf', 'required autocomplete="new-password"')}</label>
    <button class="btn">Alterar senha</button><div id="ret-senha"></div></form></section></div>`);
};
window.salvarDados = f => ocupado_(f, async () => {
  const d = Object.fromEntries(new FormData(f)); limparErros(f);
  if (d.nome.trim().split(/\s+/).length < 2) return erroCampo(f, 'nome', 'Informe nome e sobrenome.');
  if (soDig(d.celular).length < 10) return erroCampo(f, 'celular', 'Celular incompleto.');
  if ('cpf' in d && !cpfValido(d.cpf)) return erroCampo(f, 'cpf', 'CPF inválido.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) return erroCampo(f, 'email', 'E-mail inválido.');
  try { await api('/api/eu', { metodo: 'PUT', dados: d }); await carregarDados(); }
  catch (e) { return erroServidor(f, e, '#ret-dados'); }
  const volta = new URLSearchParams(location.hash.split('?')[1] || '').get('volta');
  if (volta) { toast('Cadastro completo!'); location.hash = volta; return; }
  $('#ret-dados').innerHTML = '<p class="aviso">Dados salvos.</p>';
});
window.alterarSenha = f => ocupado_(f, async () => {
  const d = Object.fromEntries(new FormData(f)); limparErros(f);
  if (d.senha.length < 6) return erroCampo(f, 'senha', 'A senha precisa ter pelo menos 6 caracteres.');
  if (d.senha !== d.conf) return erroCampo(f, 'conf', 'As senhas não conferem.');
  try { await api('/api/eu/senha', { metodo: 'POST', dados: { atual: d.atual, senha: d.senha } }); }
  catch (e) { return erroServidor(f, e, '#ret-senha'); }
  f.reset(); f.querySelector('.forca').dataset.n = '';
  $('#ret-senha').innerHTML = '<p class="aviso">Senha alterada.</p>';
});

// ---------- Minhas reservas ----------
P['minhas-reservas'] = () => {
  const h = hospedeAtual(); if (!h) return irParaLogin();
  const rs = db.get('reservas').filter(r => r.hospede === h.id);
  const d = hoje();
  const proximas = rs.filter(r => r.status !== 'cancelada' && r.saida >= d).sort((a, b) => a.entrada.localeCompare(b.entrada));
  const anteriores = rs.filter(r => r.status !== 'cancelada' && r.saida < d).sort((a, b) => b.entrada.localeCompare(a.entrada));
  const canceladas = rs.filter(r => r.status === 'cancelada').sort((a, b) => b.entrada.localeCompare(a.entrada));
  const nomeUn = r => (unidade(r.unidade) || { nome: 'Unidade' }).nome, fotoUn = r => (unidade(r.unidade) || { fotos: [] }).fotos[0] || '';
  const destaque = proximas[0];
  const quando = r => { const n = diasAte(r.entrada); return r.entrada <= d ? 'Hospedado agora' : n === 1 ? 'Amanhã' : `Faltam ${n} dias`; };
  const acoes = (r, grande) => `${r.status === 'aguardando' ? `<a class="btn ${grande ? '' : 'btn-sm'}" href="#/confirmacao/${r.id}"><i class="fa fa-qrcode"></i> Pagar sinal</a>` : `<a class="btn btn-claro ${grande ? '' : 'btn-sm'}" href="#/confirmacao/${r.id}">Ver reserva</a>`}
    ${podeCancelar(r) ? `<button class="link-acao" onclick="cancelarMinha('${r.id}')">Cancelar</button>` : ''}`;
  const cartao = r => `<article class="rh-card ${r.status}"><img src="${fotoUn(r)}" alt="" loading="lazy"><div class="rh-info">
      <div class="rh-linha1"><h3>${esc(nomeUn(r))}</h3>${selo(r.status)}</div>
      <p class="rh-datas"><i class="far fa-calendar"></i> ${dBR(r.entrada)} a ${dBR(r.saida)} · ${noites(r.entrada, r.saida).length} noite(s)</p>
      <p class="rh-total">${fmt(r.total)} <small>· código ${r.id}</small></p>
      <div class="rh-acoes">${r.status === 'cancelada' ? '' : acoes(r)}</div></div></article>`;
  const grupo = (tit, lista) => lista.length ? `<section class="rh-grupo"><h2>${tit} <span>${lista.length}</span></h2><div class="rh-lista">${lista.map(cartao).join('')}</div></section>` : '';
  const msg = destaque ? encodeURIComponent(`Olá! Tenho a reserva ${destaque.id} (${nomeUn(destaque)}, ${dBR(destaque.entrada)}).`) : '';
  const hero = destaque ? `<section class="rh-destaque">
      <div class="rh-foto" style="background-image:url('${fotoUn(destaque)}')"><span class="rh-quando">${quando(destaque)}</span></div>
      <div class="rh-dest-info"><p class="rh-rotulo">Sua próxima estadia</p><h2>${esc(nomeUn(destaque))}</h2>
        <div class="rh-datas-g"><div><span>Entrada</span><b>${dBR(destaque.entrada)}</b><small>a partir das 15h</small></div><div><span>Saída</span><b>${dBR(destaque.saida)}</b><small>até as 12h</small></div></div>
        <p class="rh-status">${selo(destaque.status)} <span>${destaque.status === 'aguardando' ? `Pague o sinal de <b>${fmt(destaque.sinal || destaque.total / 2)}</b> para garantir as datas.` : destaque.status === 'comprovante' ? 'Recebemos seu comprovante. Vamos confirmar em breve.' : `Restante no check-in: <b>${fmt(destaque.total - (destaque.sinal || destaque.total / 2))}</b>.`}</span></p>
        <div class="rh-dest-acoes">${acoes(destaque, true)}<a class="btn btn-claro" href="#/como-chegar"><i class="fa fa-route"></i> Como chegar</a><a class="btn btn-claro" target="_blank" rel="noopener" href="https://wa.me/${esc(CMS.contato.whatsapp)}?text=${msg}"><i class="fab fa-whatsapp"></i> Falar com a pousada</a></div>
      </div></section>` : `<section class="rh-vazio"><i class="far fa-calendar-plus"></i><h2>Nenhuma estadia marcada</h2><p>Escolha um bangalô e as datas. O total aparece na hora.</p><a class="btn" href="#/reservas">Fazer uma reserva</a></section>`;
  return areaHospede(h, 'reservas', hero + grupo('Próximas', proximas.slice(1)) + grupo('Anteriores', anteriores) + grupo('Canceladas', canceladas)
    + (rs.length ? `<p class="rh-politica">Cancelamento sem custo até 15 dias antes do check-in. <a href="#/politica">Ver política</a></p>` : ''));
};
window.cancelarMinha = async id => {
  const r = db.get('reservas').find(x => x.id === id); if (!r) return;
  const dias = diasAte(r.entrada);
  if (dias < 15 && r.status !== 'aguardando') return alert(`Faltam ${dias} dia(s) para o check-in. Pela política, o cancelamento precisa de 15 dias de antecedência. Fale conosco pelo WhatsApp.`);
  if (!confirm(`Cancelar a reserva ${r.id} (${dBR(r.entrada)} a ${dBR(r.saida)})? Essa ação não pode ser desfeita.`)) return;
  try { await api(`/api/reservas/${id}/cancelar`, { metodo: 'POST' }); toast('Reserva cancelada. Enviamos a confirmação por e-mail.'); await atualizar(); }
  catch (e) { alert(e.message); }
};
// cancelamento com código + e-mail (formulário antigo da política)
window.cancelar = f => ocupado_(f, async () => {
  const { id, email } = Object.fromEntries(new FormData(f)), out = $('#ret-cancel');
  try { await api('/api/cancelar-por-codigo', { metodo: 'POST', dados: { id, email } }); out.innerHTML = '<p class="aviso">Reserva cancelada. Você pode ficar com crédito, remarcar ou pedir devolução pelo WhatsApp.</p>'; }
  catch (e) { out.innerHTML = `<p class="aviso erro">${esc(e.message)}</p>`; }
});

// ---------- Gestão (pousada) ----------
window.confirmarPagamento = async id => {
  if (!confirm('Confirmar que o sinal desta reserva caiu na conta? O hóspede recebe um e-mail de confirmação.')) return;
  try { await api(`/api/admin/reservas/${id}/confirmar`, { metodo: 'POST' }); toast('Reserva confirmada e hóspede avisado.'); await atualizar(); }
  catch (e) { alert(e.message); }
};
window.cancelarGestao = async id => {
  if (!confirm('Cancelar esta reserva? O hóspede recebe um e-mail avisando.')) return;
  try { await api(`/api/admin/reservas/${id}/cancelar`, { metodo: 'POST' }); toast('Reserva cancelada.'); await atualizar(); }
  catch (e) { alert(e.message); }
};
// baixa o comprovante (precisa do login, por isso não é um link direto)
window.verComprovante = async id => {
  try {
    const r = await fetch(API_BASE + `/api/admin/reservas/${id}/comprovante`, { headers: { Authorization: 'Bearer ' + tokenSessao() } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || 'Não foi possível abrir.');
    window.open(URL.createObjectURL(await r.blob()), '_blank');
  } catch (e) { alert(e.message); }
};

// ---------- janela "Email" dos artigos (enviar link a um amigo) ----------
window.abrirEmail = titulo => {
  location.href = 'mailto:?' + new URLSearchParams({ subject: titulo, body: location.href }).toString().replace(/\+/g, '%20');
};

// ---------- pop-up do cupom de desconto ----------
// Aparece uma vez para o visitante (depois de alguns segundos ou quando o mouse vai sair da página).
// Quem fecha não vê de novo por 30 dias; quem pede o cupom não vê mais.
const pctTxt = p => String(+p).replace('.', ',');
const cupomLigado = () => CMS.cupom && CMS.cupom.ativo === 'sim' && +CMS.cupom.porcentagem > 0;
const ROTAS_SEM_CUPOM = /^#\/(gestao|login|cadastro|reservar|confirmacao|minhas-reservas|meus-dados|admin)/;
function podeMostrarCupom() {
  if (!cupomLigado() || emManutencao() || sessao() || ROTAS_SEM_CUPOM.test(location.hash) || document.querySelector('.cupom-modal')) return false;
  const v = JSON.parse(localStorage.getItem('tg_cupom') || '{}');
  return !v.enviado && !(v.fechado && Date.now() - v.fechado < 30 * 864e5);
}
function abrirCupom() {
  if (!podeMostrarCupom()) return;
  const C = CMS.cupom, foto = (UN[0] && UN[0].fotos[0]) || urlMidia(CMS.home.chalesFoto);
  const d = document.createElement('dialog'); d.className = 'cupom-modal'; d.setAttribute('aria-labelledby', 'cupom-tit');
  d.innerHTML = `<div class="cupom-card">
    <img class="cupom-foto" src="${esc(foto)}" alt="">
    <div class="cupom-corpo">
      <button type="button" class="cupom-fechar" aria-label="Fechar"><i class="fa fa-times" aria-hidden="true"></i></button>
      <div class="cupom-passo">
        <p class="cupom-selo"><i class="fa fa-ticket-alt" aria-hidden="true"></i> Primeira reserva</p>
        <h2 id="cupom-tit">${esc(C.titulo.replace('{p}', pctTxt(C.porcentagem)))}</h2>
        <p class="cupom-texto">${esc(C.texto)}</p>
        <form novalidate>
          <label>Seu e-mail<input type="email" name="email" autocomplete="email" inputmode="email" required placeholder="nome@email.com"></label>
          <input name="site" tabindex="-1" autocomplete="off" aria-hidden="true" class="pote">
          <button class="btn btn-block">Receber meu cupom <i class="fa fa-arrow-right" aria-hidden="true"></i></button>
          <p class="cupom-erro" role="alert"></p>
        </form>
        <p class="cupom-letra">O código vai só para esse e-mail. Sem spam: só novidades da pousada.</p>
      </div>
    </div></div>`;
  const fechar = (lembrar = true) => {
    if (lembrar) { const v = JSON.parse(localStorage.getItem('tg_cupom') || '{}'); localStorage.setItem('tg_cupom', JSON.stringify({ ...v, fechado: Date.now() })); }
    d.classList.add('saindo'); setTimeout(() => d.remove(), 180);
  };
  d.querySelector('.cupom-fechar').onclick = () => fechar();
  d.addEventListener('cancel', e => { e.preventDefault(); fechar(); });
  d.addEventListener('click', e => { if (e.target === d) fechar(); });
  d.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, email = f.email.value.trim(), erro = f.querySelector('.cupom-erro'), b = f.querySelector('button');
    erro.textContent = '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { erro.textContent = 'Digite um e-mail válido.'; f.email.focus(); return; }
    b.disabled = true; b.classList.add('carregando');
    try {
      await api('/api/cupom', { metodo: 'POST', dados: { email, site: f.site.value } });
      localStorage.setItem('tg_cupom', JSON.stringify({ enviado: Date.now() }));
      d.querySelector('.cupom-passo').innerHTML = `<p class="cupom-selo ok"><i class="fa fa-check" aria-hidden="true"></i> Cupom enviado</p>
        <h2 id="cupom-tit">Confira seu e-mail</h2>
        <p class="cupom-texto">Mandamos o código de ${pctTxt(C.porcentagem)}% para <b>${esc(email)}</b>. Se não aparecer em alguns minutos, olhe também no spam.</p>
        <p class="cupom-texto">Use o código na tela de confirmação da reserva.</p>
        <a class="btn btn-block" href="#/reservas">Escolher as datas</a>`;
      d.querySelector('.cupom-passo a').onclick = () => fechar(false);
    } catch (err) { erro.textContent = err.message; b.disabled = false; b.classList.remove('carregando'); }
  };
  document.body.appendChild(d); d.showModal();
  setTimeout(() => d.querySelector('input[type=email]')?.focus({ preventScroll: true }), 50);
}
window.abrirCupom = abrirCupom;
let tCupom;
function agendarCupom() {
  clearTimeout(tCupom);
  if (podeMostrarCupom()) tCupom = setTimeout(abrirCupom, Math.max(2, +CMS.cupom.atraso || 8) * 1000);
}
// computador: abre também quando o mouse sai pelo topo (indo fechar a aba)
document.addEventListener('mouseout', e => { if (!e.relatedTarget && e.clientY <= 0 && podeMostrarCupom()) { clearTimeout(tCupom); abrirCupom(); } });

// ---------- cupom na confirmação da reserva ----------
let cupomAplicado = null; // { codigo, porcentagem }
// data de entrada da estadia que está na tela (calendário ou confirmação)
const entradaNaTela = () => /^#\/reservas/.test(location.hash) ? cal.ent : new URLSearchParams(location.hash.split('?')[1] || '').get('entrada');
const redesenharReserva = () => { if ($('#reserva-app')) redesenharCal(); else render({ manter: true }); };
window.aplicarCupom = async f => {
  const cod = f.cupom.value.trim().toUpperCase(), out = f.querySelector('.cupom-ret');
  if (!cod) return;
  const b = f.querySelector('button'); b.disabled = true;
  const ent = entradaNaTela();
  try { cupomAplicado = await api('/api/cupom/' + encodeURIComponent(cod) + (ent ? '?entrada=' + ent : '')); redesenharReserva(); }
  catch (e) { out.innerHTML = `<span class="erro">${esc(e.message)}</span>`; b.disabled = false; }
};
window.tirarCupom = () => { cupomAplicado = null; redesenharReserva(); };
// cupom com validade só desconta se a entrada for até o último dia dele
const cupomForaDaData = () => cupomAplicado?.validade && entradaNaTela() && entradaNaTela() > cupomAplicado.validade;
const comCupom = o => {
  if (!cupomAplicado || cupomForaDaData()) return { ...o, desconto: 0 };
  const desconto = Math.round(o.total * cupomAplicado.porcentagem) / 100, total = Math.round((o.total - desconto) * 100) / 100;
  return { ...o, original: o.total, desconto, total, sinal: Math.round(total * (+CMS.precos.sinal || 50)) / 100 };
};
// total com cupom: preço antigo pequeno e riscado, preço com desconto em destaque
const precoTotal = o => {
  const riscado = Math.max(o.totalCheio || 0, o.desconto > 0 ? o.original : 0);
  return riscado > o.total
    ? `<span class="preco-cupom"><s aria-label="Preço sem desconto">${fmt(riscado)}</s><b class="com-desconto">${fmt(o.total)}</b></span>`
    : `<b>${fmt(o.total)}</b>`;
};
const caixaCupom = o => cupomAplicado && cupomForaDaData()
  ? `<div class="cupom-aplicado invalido"><span><i class="fa fa-exclamation-circle" aria-hidden="true"></i> Cupom inválido para essa data: o <b>${esc(cupomAplicado.codigo)}</b> vale para entradas até ${dBR(cupomAplicado.validade)}.</span><button type="button" class="link-acao" onclick="tirarCupom()">remover</button></div>`
  : cupomAplicado
  ? `<div class="cupom-aplicado"><span><i class="fa fa-ticket-alt" aria-hidden="true"></i> Cupom <b>${esc(cupomAplicado.codigo)}</b> · ${pctTxt(cupomAplicado.porcentagem)}% de desconto</span><span>− ${fmt(o.desconto)}</span><button type="button" class="link-acao" onclick="tirarCupom()">remover</button></div>`
  : `<form class="cupom-campo" onsubmit="event.preventDefault();aplicarCupom(this)"><label>Cupom de desconto<span><input name="cupom" autocomplete="off" placeholder="Digite o código" maxlength="20"><button class="btn btn-sm btn-claro">Aplicar</button></span></label><small class="cupom-ret" role="status"></small></form>`;

// ---------- menu conforme quem está logado ----------
function atualizarMenu() {
  const s = sessao(), link = $('#link-login'); if (!link) return;
  document.querySelectorAll('#menu .extra').forEach(e => e.remove());
  if (s?.tipo === 'admin') { link.textContent = 'Gestão'; link.href = '#/gestao'; }
  else if (s?.tipo === 'hospede') { link.textContent = 'Área do hóspede'; link.href = '#/minhas-reservas'; }
  else { link.textContent = 'Entrar'; link.href = '#/login'; }
  if (s) link.insertAdjacentHTML('afterend', '<a href="#" class="extra" onclick="event.preventDefault();sair()">Sair</a>');
  $('#offcanvas .oc-menu').innerHTML = $('#menu').innerHTML.replace('id="link-login"', '');
}
window.atualizarMenu = atualizarMenu;
// a primeira renderização acontece no fim de admin.js
