// Pedidos da loja: registro, aviso por e-mail, painel e acompanhamento.
const ORIGENS = ["https://sonho-de-vestido-modas.vercel.app", "https://sonho-de-vestido-modas.pages.dev", "https://finalizacao.sonho-de-vestido-modas.pages.dev"];
const SITUACOES = ["recebido", "pagamento confirmado", "preparando", "enviado", "entregue", "cancelado"];
const GUARDAR = 180 * 24 * 3600;
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reais = (n) => "R$ " + Number(n).toFixed(2).replace(".", ",");
const limpo = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, max);

function html(corpo, status = 200, extra = {}) {
  return new Response(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sonho de Vestido Modas</title><style>h3,article b{font-variant-numeric:slashed-zero}body{font-family:sans-serif;max-width:640px;margin:0 auto;padding:20px;color:#46000d;background:#fffdf9}article{border:1px solid #eadfcd;border-radius:8px;padding:14px;margin:12px 0}input,select,button,a.b{font:15px sans-serif;padding:10px;margin:4px 0;border-radius:4px;border:1px solid #cbb}button,a.b{background:#46000d;color:#fff;border:0;display:inline-block;text-decoration:none;cursor:pointer}input,select{width:100%;box-sizing:border-box}</style><h2>Sonho de Vestido Modas</h2>${corpo}`,
    { status, headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY", ...extra } });
}
async function excedeu(env, req, nome, max, segundos) {
  const k = `limite:${nome}:${req.headers.get("cf-connecting-ip") || "?"}`;
  const n = Number(await env.DADOS.get(k)) || 0;
  if (n >= max) return true;
  await env.DADOS.put(k, String(n + 1), { expirationTtl: segundos });
  return false;
}
const salvar = (env, p) => env.DADOS.put("pedido:" + p.id, JSON.stringify(p), { expirationTtl: GUARDAR, metadata: { t: p.quando } });
const linkDe = (url, p) => `${url.origin}/api/acompanhar?id=${p.id}`;

async function avisar(env, url, p) {
  if (!env.RESEND_API_KEY || !env.EMAIL_DESTINO) return false;
  const texto = [`Novo pedido ${p.numero} no site`, "", ...p.itens.map((i) => `${i.qtd}x ${i.nome}${i.tamanho ? " (tam. " + i.tamanho + ")" : ""} - ${reais(i.preco * i.qtd)}`), "",
    `Total dos produtos: ${reais(p.total)}${p.entrega ? " + frete dos Correios" : " (retirada a combinar)"}`,
    `Cliente: ${p.nome}`, `WhatsApp: https://wa.me/55${p.telefone}`,
    p.entrega ? `Endereço: ${p.endereco}\nCEP: ${p.cep}` : "Retirada a combinar", `Pagamento desejado: ${p.pagamento}`, "",
    "O site não cobra: confirme o pagamento no extrato antes de enviar.", `Painel: ${url.origin}/api/painel`].join("\n");
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from: "Loja <onboarding@resend.dev>", to: [env.EMAIL_DESTINO], subject: `Novo pedido ${p.numero} - ${reais(p.total)}`, text: texto }) });
  if (!r.ok) console.log("email", r.status);
  return r.ok;
}

async function novoPedido(req, env, url, cors) {
  const erro = (m, s = 400) => Response.json({ erro: m }, { status: s, headers: cors });
  if (!ORIGENS.includes(req.headers.get("origin"))) return erro("Origem não permitida.", 403);
  if (await excedeu(env, req, "pedido", 5, 3600)) return erro("Muitos pedidos seguidos. Fale com a loja pelo WhatsApp.", 429);
  let d; try { d = await req.json(); } catch { return erro("Pedido inválido."); }
  const nome = limpo(d.name, 100), telefone = String(d.phone || "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  const entrega = d.fulfillment !== "pickup", cep = String(d.cep || "").replace(/\D/g, ""), endereco = limpo(d.address, 250);
  if (nome.length < 2 || telefone.length < 10 || telefone.length > 11) return erro("Confira o nome e o WhatsApp com DDD.");
  if (entrega && (cep.length !== 8 || endereco.length < 5)) return erro("Confira o endereço e o CEP.");
  if (!Array.isArray(d.items) || !d.items.length || d.items.length > 20) return erro("A sacola está vazia.");
  const r = await env.BLING.fetch("https://bling/produtos");
  if (!r.ok) return erro("Catálogo indisponível. Fale com a loja pelo WhatsApp.", 503);
  const catalogo = await r.json();
  const itens = [];
  for (const i of d.items) {
    const p = catalogo.find((x) => x.id === String(i.id)), qtd = Number(i.quantity), tamanho = limpo(i.size, 20);
    if (!p || !(p.price > 0) || !(p.stock > 0) || !Number.isInteger(qtd) || qtd < 1 || qtd > Math.min(10, p.stock) || (p.sizes.length && !p.sizes.includes(tamanho)))
      return erro("Um item da sacola não está mais disponível nessa quantidade.");
    itens.push({ nome: p.name, preco: p.price, qtd, tamanho });
  }
  const id = crypto.randomUUID();
  const pedido = { id, numero: id.slice(0, 8).toUpperCase(), quando: Date.now(), nome, telefone, entrega,
    cep: entrega ? cep.slice(0, 5) + "-" + cep.slice(5) : "", endereco: entrega ? endereco : "",
    pagamento: ({ pix: "Pix", card: "Cartão", cash: "Dinheiro" })[d.payment] || "Pix",
    itens, total: itens.reduce((n, i) => n + i.preco * i.qtd, 0), situacao: "recebido", rastreio: "" };
  await salvar(env, pedido);
  pedido.avisado = await avisar(env, url, pedido).catch(() => false);
  await salvar(env, pedido);
  return Response.json({ numero: pedido.numero, link: linkDe(url, pedido) }, { headers: cors });
}

async function acompanhar(env, url) {
  const p = await env.DADOS.get("pedido:" + (url.searchParams.get("id") || ""), "json");
  if (!p) return html("<p>Pedido não encontrado.</p>", 404);
  return html(`<article><h3>Pedido ${esc(p.numero)}</h3><p>Situação: <b>${esc(p.situacao)}</b></p><p>${p.itens.map((i) => esc(`${i.qtd}x ${i.nome} ${i.tamanho}`)).join("<br>")}</p><p>Total dos produtos: ${reais(p.total)}</p>${p.rastreio ? `<p>Código de rastreio: <b>${esc(p.rastreio)}</b></p><a class="b" href="https://rastreamento.correios.com.br/app/index.php" target="_blank" rel="noopener noreferrer">Rastrear nos Correios</a>` : "<p>O código de rastreio aparece aqui depois do envio.</p>"}</article><p><a href="https://wa.me/5516999975202">Falar com a loja</a></p>`);
}

// Acesso por pessoa: CHAVES_PAINEL="Nome:senha;Nome:senha". Sem ela, vale CHAVE_PAINEL.
const pessoas = (env) => (env.CHAVES_PAINEL
  ? env.CHAVES_PAINEL.split(";").map((x) => { const i = x.indexOf(":"); return [x.slice(0, i).trim(), x.slice(i + 1)]; })
  : [["Loja", env.CHAVE_PAINEL]]).filter(([n, s]) => n && s);
// Registro de acesso ao painel (sem dados do cliente), guardado por 180 dias.
const registrar = (env, quem, acao) => env.DADOS.put(`log:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`, "1",
  { expirationTtl: GUARDAR, metadata: { t: new Date().toISOString(), quem, acao } });

async function painel(req, env, url) {
  if (!pessoas(env).length) return html("<p>Falta cadastrar a senha do painel na Cloudflare.</p>", 503);
  const entrar = (m, s = 200) => html(`<p>${m}</p><form method="post"><input type="password" name="chave" placeholder="Senha do painel" required><button>Entrar</button></form>`, s);
  const sessao = /(?:^|; )sessao=([\w-]+)/.exec(req.headers.get("cookie") || "")?.[1];
  const logado = sessao && (await env.DADOS.get("sessao:" + sessao));
  // Quem perde a senha cadastrada perde também a sessão aberta.
  const quem = pessoas(env).some(([n]) => n === logado) ? logado : null;
  const voltar = (extra = {}) => new Response(null, { status: 303, headers: { location: "/api/painel", ...extra } });
  if (req.method === "POST") {
    if (req.headers.get("origin") !== url.origin) return html("<p>Pedido recusado.</p>", 403);
    const f = await req.formData();
    if (f.has("chave")) {
      if (await excedeu(env, req, "senha", 8, 900)) return entrar("Muitas tentativas. Espere 15 minutos.", 429);
      const pessoa = pessoas(env).find(([, s]) => s === f.get("chave"));
      if (!pessoa) { await registrar(env, "?", "senha incorreta"); return entrar("Senha incorreta.", 403); }
      await registrar(env, pessoa[0], "entrou");
      const nova = crypto.randomUUID();
      await env.DADOS.put("sessao:" + nova, pessoa[0], { expirationTtl: 43200 });
      return voltar({ "set-cookie": `sessao=${nova}; Path=/api/painel; Max-Age=43200; HttpOnly; Secure; SameSite=Strict` });
    }
    if (!quem) return entrar("Entre novamente.", 401);
    const p = await env.DADOS.get("pedido:" + f.get("id"), "json");
    if (p) {
      if (SITUACOES.includes(f.get("situacao"))) p.situacao = f.get("situacao");
      p.rastreio = limpo(f.get("rastreio"), 30).toUpperCase().replace(/\s/g, "");
      await salvar(env, p);
      await registrar(env, quem, `pedido ${p.numero}: ${p.situacao}`);
    }
    return voltar();
  }
  if (!quem) return entrar("Área da loja.");
  const chaves = (await env.DADOS.list({ prefix: "pedido:" })).keys.sort((a, b) => (b.metadata?.t || 0) - (a.metadata?.t || 0)).slice(0, 40);
  const pedidos = (await Promise.all(chaves.map((k) => env.DADOS.get(k.name, "json")))).filter(Boolean);
  const logs = (await env.DADOS.list({ prefix: "log:" })).keys.slice(-30).reverse();
  const registro = `<details><summary>Registro de acesso</summary>${logs.map((k) => `<p>${esc(new Date(k.metadata.t).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }))} · ${esc(k.metadata.quem)} · ${esc(k.metadata.acao)}</p>`).join("")}</details>`;
  return html(registro + (pedidos.length ? pedidos.map((p) => {
    const msg = `Olá, ${p.nome}! Seu pedido ${p.numero} na Sonho de Vestido Modas está: ${p.situacao}.${p.rastreio ? " Código de rastreio dos Correios: " + p.rastreio + "." : ""} Acompanhe: ${linkDe(url, p)}`;
    return `<article><b>${esc(p.numero)}</b> · ${esc(new Date(p.quando).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }))}<p>${p.itens.map((i) => esc(`${i.qtd}x ${i.nome} ${i.tamanho}`)).join("<br>")}<br>${reais(p.total)} · ${esc(p.pagamento)}</p><p>${esc(p.nome)} · ${esc(p.telefone)}<br>${p.entrega ? esc(p.endereco) + "<br>CEP " + esc(p.cep) : "Retirada a combinar"}</p>${p.avisado === false ? "<p>⚠ O e-mail de aviso não foi enviado.</p>" : ""}<form method="post"><input type="hidden" name="id" value="${esc(p.id)}"><select name="situacao">${SITUACOES.map((s) => `<option${s === p.situacao ? " selected" : ""}>${s}</option>`).join("")}</select><input name="rastreio" maxlength="30" placeholder="Código de rastreio" value="${esc(p.rastreio)}"><button>Salvar</button></form><a class="b" target="_blank" rel="noopener noreferrer" href="https://wa.me/55${esc(p.telefone)}?text=${encodeURIComponent(msg)}">Enviar pelo WhatsApp</a></article>`;
  }).join("") : "<p>Nenhum pedido ainda.</p>"));
}

export async function onRequest({ request: req, env }) {
  const url = new URL(req.url), origem = req.headers.get("origin");
  const cors = ORIGENS.includes(origem) ? { "access-control-allow-origin": origem, "access-control-allow-headers": "content-type", vary: "origin" } : {};
  if (url.pathname === "/api/pedido" && req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (url.pathname === "/api/pedido" && req.method === "POST") return novoPedido(req, env, url, cors);
  if (url.pathname === "/api/acompanhar") return acompanhar(env, url);
  if (url.pathname === "/api/painel") return painel(req, env, url);
  return new Response("não encontrado", { status: 404 });
}
