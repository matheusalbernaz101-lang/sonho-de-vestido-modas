const AUTH = "https://www.bling.com.br/Api/v3/oauth/authorize";
const API = "https://api.bling.com.br/Api/v3";
const ORIGENS = ["https://sonho-de-vestido-modas.vercel.app", "https://sonho-de-vestido-modas.pages.dev", "https://finalizacao.sonho-de-vestido-modas.pages.dev"];
const CACHE_MS = 5 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pagina = (texto, status = 200, extra = "") => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sonho de Vestido x Bling</title><body style="font-family:sans-serif;max-width:420px;margin:40px auto;padding:0 16px"><h2>Sonho de Vestido x Bling</h2><p>${texto}</p>${extra}`,
  { status, headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
const configurado = (env) => env.BLING_CLIENT_ID && env.BLING_CLIENT_SECRET && env.CHAVE_CONEXAO;

async function pedirToken(env, dados) {
  const r = await fetch(API + "/oauth/token", {
    method: "POST",
    headers: { authorization: "Basic " + btoa(env.BLING_CLIENT_ID + ":" + env.BLING_CLIENT_SECRET), "content-type": "application/x-www-form-urlencoded", accept: "1.0" },
    body: new URLSearchParams(dados),
  });
  if (!r.ok) throw new Error("token " + r.status);
  const t = await r.json();
  const salvo = { acesso: t.access_token, renovacao: t.refresh_token, expira: Date.now() + (t.expires_in - 120) * 1000 };
  await env.DADOS.put("tokens", JSON.stringify(salvo));
  return salvo;
}
async function token(env, forcar = false) {
  const t = await env.DADOS.get("tokens", "json");
  if (!t) throw new Error("sem conexao");
  if (!forcar && Date.now() < t.expira) return t.acesso;
  return (await pedirToken(env, { grant_type: "refresh_token", refresh_token: t.renovacao })).acesso;
}
async function bling(env, caminho) {
  const acesso = await token(env);
  await sleep(350); // limite do Bling: 3 chamadas por segundo
  const r = await fetch(API + caminho, { headers: { authorization: "Bearer " + acesso, accept: "application/json" } });
  if (!r.ok) throw new Error("bling " + r.status);
  return (await r.json()).data;
}
export function tamanhoDe(nome = "") {
  const m = /tamanho\s*:\s*([^;]+)/i.exec(nome);
  return m ? m[1].trim() : "";
}
async function catalogo(env) {
  const lista = [];
  for (let p = 1; p <= 5; p++) {
    const parte = await bling(env, `/produtos?criterio=2&tipo=T&limite=100&pagina=${p}`);
    lista.push(...parte);
    if (parte.length < 100) break;
  }
  const saida = [];
  // limite de chamadas por execucao no plano gratuito: no maximo 40 vestidos detalhados
  for (const item of lista.filter((x) => x.preco > 0 && !x.idProdutoPai).slice(0, 40)) {
    const d = await bling(env, "/produtos/" + item.id);
    const variacoes = d.variacoes || [];
    let tamanhos = [], estoque = item.estoque?.saldoVirtualTotal ?? 0;
    if (variacoes.length) {
      const q = variacoes.map((v) => "idsProdutos[]=" + v.id).join("&");
      const saldos = await bling(env, "/estoques/saldos?" + q);
      const porId = new Map(saldos.map((s) => [s.produto.id, s.saldoVirtualTotal]));
      const comSaldo = variacoes.filter((v) => (porId.get(v.id) || 0) > 0);
      tamanhos = [...new Set(comSaldo.map((v) => tamanhoDe(v.variacao?.nome || v.nome)).filter(Boolean))];
      estoque = comSaldo.reduce((n, v) => n + porId.get(v.id), 0);
    }
    const imagens = d.midia?.imagens;
    saida.push({
      id: String(d.id), name: d.nome, price: d.preco, sizes: tamanhos, stock: estoque,
      description: String(d.descricaoCurta || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
      image_url: imagens?.externas?.[0]?.link || imagens?.internas?.[0]?.link || item.imagemURL || "",
    });
  }
  return saida;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), origem = req.headers.get("origin");
    if (url.pathname === "/produtos" && req.method === "GET") {
      const h = { "content-type": "application/json;charset=utf-8", "cache-control": "no-store", vary: "origin" };
      if (ORIGENS.includes(origem)) h["access-control-allow-origin"] = origem;
      let guardado = await env.DADOS.get("catalogo", "json");
      if (!guardado || Date.now() - guardado.quando > CACHE_MS) {
        try {
          guardado = { quando: Date.now(), produtos: await catalogo(env) };
          await env.DADOS.put("catalogo", JSON.stringify(guardado));
        } catch (e) {
          console.log(e.message);
          if (!guardado) return new Response('{"erro":"catalogo indisponivel"}', { status: 503, headers: h });
        }
      }
      return new Response(JSON.stringify(guardado.produtos), { headers: h });
    }
    if (url.pathname === "/conectar") {
      if (!configurado(env)) return pagina("Falta cadastrar as chaves no painel da Cloudflare.", 503);
      const form = '<form method="post"><p><input type="password" name="chave" placeholder="Chave de conexão" required style="padding:10px;width:100%"></p><button style="padding:10px 18px">Conectar ao Bling</button></form>';
      if (req.method !== "POST") return pagina("Digite a chave de conexão que você criou.", 200, form);
      if ((await req.formData()).get("chave") !== env.CHAVE_CONEXAO) return pagina("Chave incorreta.", 403, form);
      const state = crypto.randomUUID();
      await env.DADOS.put("state:" + state, "1", { expirationTtl: 600 });
      return Response.redirect(`${AUTH}?response_type=code&client_id=${encodeURIComponent(env.BLING_CLIENT_ID)}&state=${state}`, 302);
    }
    if (url.pathname === "/retorno") {
      const code = url.searchParams.get("code"), state = url.searchParams.get("state");
      if (!configurado(env) || !code || !state || !(await env.DADOS.get("state:" + state))) return pagina("Pedido inválido ou vencido. Comece de novo em /conectar.", 400);
      await env.DADOS.delete("state:" + state);
      try { await pedirToken(env, { grant_type: "authorization_code", code }); }
      catch (e) { console.log(e.message); return pagina("O Bling recusou a conexão. Confira o Client ID e o Client Secret.", 502); }
      await env.DADOS.delete("catalogo");
      return pagina("Conectado! Pode fechar esta página.");
    }
    if (url.pathname === "/") return pagina((await env.DADOS.get("tokens")) ? "Situação: conectado." : "Situação: ainda não conectado.");
    return new Response("não encontrado", { status: 404 });
  },
  async scheduled(_e, env) {
    if (configurado(env) && (await env.DADOS.get("tokens"))) await token(env, true);
  },
};
