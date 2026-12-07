#!/usr/bin/env node
// Coletor dos perfis do Rocket League Tracker para o ranking no GitHub Pages.
//
// Como funciona: abre cada perfil em um Chrome de verdade (Playwright), deixa o próprio
// site fazer a chamada à API e captura a resposta. Depois grava tudo em dados.json,
// que a página estática lê. Opcionalmente faz git add/commit/push para publicar.
//
// Uso:
//   node coletar.mjs                        coleta e grava dados.json ao lado do script
//   node coletar.mjs --publicar             coleta, grava e envia ao GitHub (git push)
//   node coletar.mjs --saida=../dados.json  grava em outro lugar (ex.: a pasta da página)
//   node coletar.mjs --headless             sem janela (o Cloudflare pode barrar)

import fs from "node:fs/promises";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const PASTA = path.dirname(fileURLToPath(import.meta.url));
const TEMPO = 90_000;
const API = /^\/api\/v2\/rocket-league\/standard\/profile\/[^/]+\/[^/]+\/?$/;
const PLAT = { epic: "epic", steam: "steam", psn: "psn", ps: "psn", playstation: "psn", xbl: "xbl", xbox: "xbl", switch: "switch" };

const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };

// ---------- funções puras (testáveis) ----------
export function lerPerfis(txt) {
  const itens = [], vistos = new Set();
  for (const bruto of String(txt).split(/\r?\n/)) {
    const linha = bruto.trim();
    if (!linha || linha.startsWith("#")) continue;
    const partes = linha.split("|"), ref = partes[0].trim(), apelido = (partes[1] || "").trim();
    let plat, id;
    const m = /\/rocket-league\/profile\/([^/?#\s]+)\/([^/?#]+)/i.exec(ref);
    if (m) { plat = m[1]; id = dec(m[2]).trim(); }
    else { const i = ref.indexOf(":"); if (i > 0) { plat = ref.slice(0, i); id = ref.slice(i + 1).trim(); } }
    plat = PLAT[(plat || "").toLowerCase()];
    if (!plat || !id) continue;
    const chave = plat + ":" + id.normalize("NFC").toLowerCase();
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    itens.push({ plat, id, apelido, chave, url: `https://rocketleague.tracker.network/rocket-league/profile/${plat}/${encodeURIComponent(id)}/overview` });
  }
  return itens;
}

// Mantém só o que a página usa (playlists e estatísticas lifetime), para o arquivo ficar leve.
export function enxuto(d) {
  return {
    platformInfo: d.platformInfo,
    metadata: d.metadata,
    segments: d.segments.filter((s) => s.type === "playlist" || s.type === "overview"),
  };
}

// Para cada perfil da lista: usa o dado novo; se a coleta falhou, mantém o antigo.
export function montarSaida(perfis, antigos, novos) {
  return perfis
    .map((p) => novos.get(p.chave) || antigos.find((a) => a && a.perfil === p.chave))
    .filter(Boolean);
}

// ---------- coleta ----------
async function coletarUm(ctx, p) {
  const page = await ctx.newPage();
  try {
    const resposta = page.waitForResponse(
      (r) => r.request().method() === "GET" && r.url().startsWith("https://api.tracker.gg") && API.test(new URL(r.url()).pathname),
      { timeout: TEMPO }
    );
    resposta.catch(() => {});
    await page.goto(p.url, { waitUntil: "domcontentloaded", timeout: TEMPO });
    let r;
    try { r = await resposta; }
    catch {
      const titulo = await page.title().catch(() => "");
      throw new Error(/just a moment|cloudflare|attention required/i.test(titulo)
        ? "o Cloudflare pediu verificação (resolva na janela do Chrome e rode de novo)"
        : "a página não chamou a API a tempo");
    }
    if (r.status() !== 200) throw new Error(`HTTP ${r.status()} (perfil privado, inexistente ou bloqueado)`);
    const d = (await r.json())?.data;
    if (!d?.platformInfo || !Array.isArray(d.segments)) throw new Error("resposta sem dados de perfil");
    return d;
  } finally {
    await page.close().catch(() => {});
  }
}

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

export function publicar(arquivo) {
  const cwd = path.dirname(arquivo), nome = path.basename(arquivo);
  const sh = (c) => execSync(c, { cwd, stdio: "inherit" });
  sh(`git add "${nome}"`);
  try { execSync("git diff --cached --quiet", { cwd }); console.log("Nada novo para publicar."); return; } catch {}
  sh('git commit -m "Atualiza dados dos jogadores"');
  sh("git push");
  console.log("Publicado. O GitHub Pages leva cerca de 1 minuto para atualizar.");
}

async function main() {
  const args = process.argv.slice(2);
  const saidaArg = args.find((a) => a.startsWith("--saida="));
  const saida = path.resolve(PASTA, saidaArg ? saidaArg.slice(8) : "dados.json");

  const perfis = lerPerfis(await fs.readFile(path.join(PASTA, "perfis.txt"), "utf8"));
  if (!perfis.length) { console.error("perfis.txt está vazio ou sem linhas válidas."); process.exit(1); }

  let antigos = [];
  try { const j = JSON.parse(await fs.readFile(saida, "utf8")); antigos = Array.isArray(j) ? j : j.perfis || []; } catch {}

  const { chromium } = await import("playwright");
  const opcoes = { headless: args.includes("--headless"), viewport: { width: 1280, height: 900 }, locale: "pt-BR" };
  const perfilChrome = path.join(PASTA, ".perfil-chrome");
  let ctx;
  try { ctx = await chromium.launchPersistentContext(perfilChrome, { ...opcoes, channel: "chrome" }); }
  catch { console.log("Google Chrome não encontrado; usando o Chromium do Playwright."); ctx = await chromium.launchPersistentContext(perfilChrome, opcoes); }

  const novos = new Map(), falhas = [];
  for (let i = 0; i < perfis.length; i++) {
    const p = perfis[i], nome = p.apelido || p.id;
    try {
      const d = await coletarUm(ctx, p);
      novos.set(p.chave, { apelido: p.apelido || undefined, perfil: p.chave, data: enxuto(d) });
      console.log(`[${i + 1}/${perfis.length}] ok: ${nome}`);
    } catch (e) {
      falhas.push(`${nome}: ${e.message}`);
      console.log(`[${i + 1}/${perfis.length}] falhou: ${nome} (${e.message})`);
    }
    if (i < perfis.length - 1) await pausa(2000 + Math.random() * 2500);
  }
  await ctx.close();

  if (!novos.size) { console.error("Nenhum perfil foi coletado; o dados.json anterior foi mantido."); process.exit(2); }
  const lista = montarSaida(perfis, antigos, novos);
  await fs.mkdir(path.dirname(saida), { recursive: true });
  await fs.writeFile(saida, JSON.stringify({ geradoEm: new Date().toISOString(), perfis: lista }));
  console.log(`\n${novos.size} de ${perfis.length} perfis coletados. Arquivo: ${saida}`);
  if (falhas.length) console.log("Mantidos os dados antigos de:\n - " + falhas.join("\n - "));
  if (args.includes("--publicar")) publicar(saida);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((e) => { console.error("Erro:", e.message); process.exit(1); });
}
