#!/usr/bin/env node
// Atualiza o dados.json com os JSONs dos perfis salvos à mão pelo navegador.
//
// Uso:
//   node importar.mjs --abrir      abre os endpoints dos perfis.txt no navegador padrão
//   (salve cada aba com Ctrl+S na pasta lacabra/profiles; o nome do arquivo não importa)
//   node importar.mjs              lê a pasta e atualiza o dados.json
//   node importar.mjs --publicar   atualiza, faz commit e git push
//   --pasta=CAMINHO                lê os JSONs de outra pasta (ex.: Downloads)

import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { lerPerfis, enxuto, montarSaida, publicar } from "./coletar.mjs";

const PASTA = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opcao = (nome, padrao) => path.resolve(PASTA, args.find((a) => a.startsWith(`--${nome}=`))?.slice(nome.length + 3) || padrao);
const quando = (e) => Date.parse(e?.data?.metadata?.lastUpdated?.value) || 0;
const chave = (plat, nome) => `${plat}:${String(nome).normalize("NFC").toLowerCase()}`;
const lerJson = async (arquivo) => JSON.parse((await fs.readFile(arquivo, "utf8")).replace(/^﻿/, ""));

const perfis = lerPerfis(await fs.readFile(path.join(PASTA, "perfis.txt"), "utf8"));

if (args.includes("--abrir")) {
  for (const p of perfis) {
    const url = `https://api.tracker.gg/api/v2/rocket-league/standard/profile/${p.plat}/${encodeURIComponent(p.id)}`;
    if (process.platform === "win32") execFile("rundll32", ["url.dll,FileProtocolHandler", url]);
    else execFile(process.platform === "darwin" ? "open" : "xdg-open", [url]);
    await new Promise((r) => setTimeout(r, 1500));
  }
  console.log(`${perfis.length} abas abertas. Salve cada uma com Ctrl+S e depois rode: node importar.mjs`);
  process.exit(0);
}

const pasta = opcao("pasta", "lacabra/profiles");
const saida = opcao("saida", "dados.json");

let antigos = [];
try { antigos = (await lerJson(saida)).perfis || []; } catch (e) { if (e.code !== "ENOENT") throw e; }

const novos = new Map(), lidos = new Set();
for (const nome of await fs.readdir(pasta)) {
  if (!nome.toLowerCase().endsWith(".json")) continue;
  let d;
  try { d = (await lerJson(path.join(pasta, nome))).data; } catch { console.log(`Ignorado (JSON inválido): ${nome}`); continue; }
  const info = d?.platformInfo;
  if (!info || !Array.isArray(d.segments)) { console.log(`Ignorado (não é um perfil): ${nome}`); continue; }
  const chaves = [info.platformUserHandle, info.platformUserIdentifier].map((n) => chave(info.platformSlug, n));
  const p = perfis.find((x) => chaves.includes(x.chave));
  if (!p) { console.log(`Ignorado (não está no perfis.txt): ${nome}`); continue; }
  lidos.add(p.chave);
  const entrada = { apelido: p.apelido || undefined, perfil: p.chave, data: enxuto(d) };
  const atual = novos.get(p.chave) || antigos.find((a) => a.perfil === p.chave);
  if (!atual || quando(entrada) > quando(atual)) novos.set(p.chave, entrada);
}

const faltam = perfis.filter((p) => !lidos.has(p.chave)).map((p) => p.apelido || p.id);
if (faltam.length) console.log(`Sem arquivo na pasta: ${faltam.join(", ")}`);

if (!novos.size) {
  console.log("Nenhum dado mais novo que o atual; o dados.json não foi alterado.");
} else {
  const lista = montarSaida(perfis, antigos, novos);
  await fs.writeFile(saida, JSON.stringify({ geradoEm: new Date().toISOString(), perfis: lista }));
  console.log(`Atualizados: ${[...novos.values()].map((e) => e.apelido || e.perfil).join(", ")}`);
}
if (args.includes("--publicar")) publicar(saida);
