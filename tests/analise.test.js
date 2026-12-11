// node --test tests/   (sem dependencias)
const test = require("node:test");
const assert = require("node:assert/strict");
const CVC = require("../analise.js");

test("reconhece o site pelo host", () => {
  assert.equal(CVC.siteDaUrl("https://www.skyscanner.com.br/transporte/passagens-aereas/saoa/rioa/260917/"), "skyscanner");
  assert.equal(CVC.siteDaUrl("https://www.skyscanner.net/transport/flights/lond/nyca/260917/"), "skyscanner");
  assert.equal(CVC.siteDaUrl("https://www.kayak.com.br/flights/SAO-RIO/2026-09-17"), "kayak");
  assert.equal(CVC.siteDaUrl("https://kayak.com.br/flights/SAO-RIO/2026-09-17"), "kayak");
  assert.equal(CVC.siteDaUrl("https://www.kayak.com/flights/SAO-RIO/2026-09-17"), null);
  assert.equal(CVC.siteDaUrl("https://evil-kayak.com.br/"), null);
  assert.equal(CVC.siteDaUrl("nao e url"), null);
});

test("rota do Skyscanner", () => {
  assert.deepEqual(
    CVC.cfgDaUrl("https://www.skyscanner.com.br/transporte/passagens-aereas/saoa/rioa/260917/260924/?adultsv2=2"),
    { origem: "SAOA", destino: "RIOA", ida: "2026-09-17", volta: "2026-09-24", adultos: 2 });
});

test("rota do Kayak: ida e volta, so ida, adultos, flexivel, varios aeroportos", () => {
  assert.deepEqual(
    CVC.cfgDaUrl("https://www.kayak.com.br/flights/SAO-RIO/2026-09-17/2026-09-24/2adults?sort=bestflight_a"),
    { origem: "SAO", destino: "RIO", ida: "2026-09-17", volta: "2026-09-24", adultos: 2 });
  assert.deepEqual(
    CVC.cfgDaUrl("https://www.kayak.com.br/flights/GRU-GIG/2026-09-17?sort=bestflight_a"),
    { origem: "GRU", destino: "GIG", ida: "2026-09-17", volta: null, adultos: 1 });
  assert.deepEqual(
    CVC.cfgDaUrl("https://www.kayak.com.br/flights/GRU,CGH-RIO/2026-09-17-flexible-1day/2026-09-24"),
    { origem: "GRU", destino: "RIO", ida: "2026-09-17", volta: "2026-09-24", adultos: 1 });
  assert.equal(CVC.cfgDaUrl("https://www.kayak.com.br/"), null);
  // a rota de um site nao vale no outro
  assert.equal(CVC.cfgDaUrl("https://www.kayak.com.br/transporte/passagens-aereas/saoa/rioa/260917/"), null);
});

test("canoniza o id de entidade do Skyscanner; Kayak ja vem no codigo da cidade", () => {
  const [sky] = CVC.canoniza({ origem: "SAOA", destino: "RIOA" }, {});
  assert.equal(sky.origem, "SAO");
  assert.equal(sky.destino, "RIO");
  const [kyk, fora] = CVC.canoniza({ origem: "SAO", destino: "RIO" }, {});
  assert.deepEqual([kyk.origem, kyk.destino, fora], ["SAO", "RIO", {}]);
});

const itin = (id, cias, opcoes) => ({
  id,
  legs: [{ carriers: { marketing: cias.map((name) => ({ name })) } }],
  pricingOptions: opcoes.map(([agentIds, amount]) => ({ agentIds, price: { amount } })),
});

const payload = (status, results) => ({
  itineraries: { context: { status }, agents: [{ id: "cvc_", name: "CVC" }, { id: "x", name: "X" }], results },
});

test("contaPorCia une polls sem contar duas vezes", () => {
  const p1 = payload("incomplete", [itin("a", ["Azul"], [[["cvc_"], 500], [["x"], 450]])]);
  const p2 = payload("complete", [
    itin("a", ["Azul"], [[["cvc_"], 480]]),
    itin("b", ["GOL Linhas Aéreas"], [[["x"], 300]]),
    itin("c", ["Azul", "GOL Linhas Aéreas"], [[["cvc_"], 900]]),
  ]);
  const r = CVC.contaPorCia([p1, p2], "cvc_");
  assert.equal(r.total_itinerarios, 3);
  assert.equal(r.itinerarios_do_agente, 2);
  assert.equal(r.busca_completou, true);
  assert.equal(r.agente_nome, "CVC");
  const azul = r.por_cia.find((l) => l.cia === "Azul");
  assert.equal(azul.voos_agente, 2);
  assert.equal(azul.menor_agente, 480);
  assert.equal(azul.menor_busca, 450);
  assert.deepEqual(r.combinadas, { "Azul+GOL Linhas Aéreas": 1 });
});

test("posicoes usam o payload mais completo", () => {
  const p = payload("complete", [
    itin("a", ["Azul"], [[["x"], 1]]),
    itin("b", ["Azul"], [[["cvc_"], 1]]),
  ]);
  const r = CVC.posicoesDoAgente([payload("incomplete", []), p], "cvc_");
  assert.deepEqual(r.posicoes, [2]);
  assert.equal(r.primeira, 2);
});

test("GOL em timeout nao herda o tempo de outra fonte (caso 8f022474)", () => {
  const log = CVC.agrupaLog({ hits: { hits: [
    { _source: { correlationId: "8f022474", "@timestamp": "2026-08-21T10:00:00Z", duration: 2776, parameters: { source: "LAT" } } },
    { _source: { correlationId: "8f022474", "@timestamp": "2026-08-21T10:00:01Z", duration: 10, parameters: { source: "GLL" } } },
  ] } });
  const falhas = CVC.falhasDasMensagens({ hits: { hits: [{ _source: {
    message: "CorrelationId: 8f022474 GwAereo consulting fail with source SGOL Detail: TimeoutException within 6000ms" } }] } });
  const [porCia, outras] = CVC.temposPorCia(log.por_correlation["8f022474"], CVC.FONTE_PARA_CIA, falhas);
  assert.equal(porCia["GOL Linhas Aéreas"].tempo_ms, null);
  assert.equal(porCia["GOL Linhas Aéreas"].timeout_ms, 6000);
  assert.equal(porCia["LATAM Airlines"].tempo_ms, 2776);
  assert.deepEqual(outras, { GLL: 10 });
});

test("routes do log", () => {
  assert.equal(CVC.rotasDoLog("SAO", "RIO", "2026-09-17", "2026-09-24"),
    "SAO,RIO,2026-09-17+RIO,SAO,2026-09-24");
  assert.equal(CVC.rotasDoLog("SAO", "RIO", "2026-09-17", null), "SAO,RIO,2026-09-17");
});

const DECOLAR = { nome: "Decolar", re: /decolar/i };

test("CVC x Decolar: menor preco de cada, % de diferenca e frente a frente", () => {
  const pl = {
    itineraries: {
      context: { status: "complete" },
      agents: [{ id: "cvc_", name: "CVC" }, { id: "decb", name: "Decolar" }, { id: "mm", name: "MaxMilhas" }],
      results: [
        itin("a", ["Azul"], [[["cvc_"], 500], [["decb"], 470], [["mm"], 300]]),   // Decolar ganha
        itin("b", ["GOL Linhas Aéreas"], [[["cvc_"], 400], [["decb"], 450]]),     // CVC ganha
        itin("c", ["GOL Linhas Aéreas"], [[["cvc_", "decb"], 600]]),              // empate
        itin("d", ["LATAM Airlines"], [[["cvc_"], 900]]),                         // so a CVC
      ],
    },
  };
  const r = CVC.contaPorCia([pl], "cvc_", DECOLAR);
  assert.equal(r.rival_participa_da_busca, true);
  assert.equal(r.rival_nome, "Decolar");
  assert.equal(r.menor_agente, 400);
  assert.equal(r.menor_rival, 450);
  assert.ok(Math.abs(r.delta_rival - (-50 / 450 * 100)) < 1e-9);   // CVC 11,1% mais barata
  assert.equal(r.itinerarios_do_rival, 3);
  assert.deepEqual(r.frente_a_frente, { cvc: 1, rival: 1, empate: 1 });
  const azul = r.por_cia.find((l) => l.cia === "Azul");
  assert.equal(azul.menor_rival, 470);
  assert.ok(Math.abs(azul.delta_rival - (30 / 470 * 100)) < 1e-9);
  const latam = r.por_cia.find((l) => l.cia === "LATAM Airlines");
  assert.equal(latam.menor_rival, null);
  assert.equal(latam.delta_rival, null);
  // numeros antigos intactos (MaxMilhas mais barata nao mexe na comparacao)
  assert.equal(azul.menor_busca, 300);
  assert.equal(r.itinerarios_do_agente, 4);
});

test("Decolar ausente da busca", () => {
  const pl = { itineraries: { context: { status: "complete" }, agents: [{ id: "cvc_", name: "CVC" }],
    results: [itin("a", ["Azul"], [[["cvc_"], 500]])] } };
  const r = CVC.contaPorCia([pl], "cvc_", DECOLAR);
  assert.equal(r.rival_participa_da_busca, false);
  assert.equal(r.menor_rival, null);
  assert.equal(r.delta_rival, null);
  // sem rival informado, a analise antiga segue igual
  assert.equal(CVC.contaPorCia([pl], "cvc_").rival, null);
});

// Formato do poll do Kayak (/i/api/search/dynamic/flights/poll), reduzido.
const kayak = () => ({
  searchId: "abc", status: "complete",
  airlines: { AD: { code: "AD", name: "Azul" }, G3: { code: "G3", name: "GOL" } },
  legs: { L1: { segments: [{ id: "S1" }, { id: "S2" }] }, L2: { segments: [{ id: "S3" }] } },
  segments: { S1: { airline: "AD" }, S2: { airline: "AD" }, S3: { airline: "G3" } },
  results: [
    { type: "ad", resultId: "anuncio" },   // card patrocinado: sem preco
    {
      type: "core", resultId: "r1", legs: [{ id: "L1" }],
      bookingOptions: [
        { providerInfo: { code: "VAIDEPROMO", displayName: "VaidePromo" }, displayPrice: { price: 1590 } },
        { providerInfo: { code: "CVCVIAGENS", displayName: "CVC Viagens" }, displayPrice: { price: 1787 } },
      ],
      optionsByFare: [{ options: [
        { providerInfo: { code: "MAXMILHAS", displayName: "MaxMilhas" }, displayPrice: { price: "R$ 1.637" } },
      ] }],
    },
    {
      type: "core", resultId: "r2", legs: [{ id: "L2" }],
      bookingOptions: [{ providerInfo: { code: "DECOLAR", displayName: "Decolar" }, fees: { rawPrice: 1675 } }],
    },
  ],
});

test("Kayak: traduz o poll para o formato da analise", () => {
  const pl = CVC.doKayak(kayak());
  const it = pl.itineraries;
  assert.equal(it.context.status, "complete");
  assert.equal(it.results.length, 2);                      // o anuncio sai
  assert.deepEqual(it.results[0].legs[0].carriers.marketing, [{ name: "Azul" }]);
  assert.deepEqual(it.results[1].legs[0].carriers.marketing, [{ name: "GOL" }]);
  const precos = it.results[0].pricingOptions.map((p) => [p.agentIds[0], p.price.amount]);
  assert.deepEqual(precos, [["VAIDEPROMO", 1590], ["cvc_", 1787], ["MAXMILHAS", 1637]]);
  assert.ok(it.agents.some((a) => a.id === "cvc_" && a.name === "CVC Viagens"));
});

test("Kayak: analise completa reconhece a CVC e a Decolar pelo nome", () => {
  const pl = kayak();
  pl.results[1].bookingOptions.push(
    { providerInfo: { code: "DECOLARBR", displayName: "Decolar" }, displayPrice: { price: 1675 } });
  const r = CVC.contaPorCia([CVC.doKayak(pl)], "cvc_", DECOLAR);
  assert.equal(r.agente_participa_da_busca, true);
  assert.equal(r.agente_nome, "CVC Viagens");
  assert.equal(r.itinerarios_do_agente, 1);
  assert.equal(r.rival_nome, "Decolar");
  assert.equal(r.menor_agente, 1787);
  assert.equal(r.menor_rival, 1675);                     // a mais barata das duas ofertas da Decolar
  assert.ok(Math.abs(r.delta_rival - (112 / 1675 * 100)) < 1e-9);
  assert.deepEqual(r.frente_a_frente, { cvc: 0, rival: 1, empate: 0 });
});

test("Kayak: corpo sem resultados de preco nao vira dado", () => {
  assert.equal(CVC.doKayak({ results: [{ type: "ad" }] }), null);
  assert.equal(CVC.doKayak({ foo: 1 }), null);
  assert.equal(CVC.doKayak(null), null);
  assert.equal(CVC.doKayak({ status: "first-phase", results: [] }), null);
});

test("Kayak: acha os resultados aninhados (JSON embutido no HTML)", () => {
  const embutido = { props: { pageProps: { initialState: { flights: kayak() } } }, outra: [1, 2] };
  const pl = CVC.doKayak(embutido);
  assert.equal(pl.itineraries.results.length, 2);
  assert.deepEqual(pl.itineraries.results[1].legs[0].carriers.marketing, [{ name: "GOL" }]);
});

test("todas as agencias, menor/maior da busca e apelidos", () => {
  const pl = {
    itineraries: {
      context: { status: "complete" },
      agents: [{ id: "cvc_", name: "CVC" }, { id: "decb", name: "Decolar" }, { id: "zup", name: "Zupper" },
               { id: "gtg", name: "Gotogate" }],
      results: [
        itin("a", ["Azul"], [[["cvc_"], 500], [["decb"], 470], [["zup"], 300], [["gtg"], 300]]),
        itin("b", ["GOL Linhas Aéreas"], [[["cvc_"], 400], [["decb"], 450], [["gtg"], 1900]]),
        itin("c", ["LATAM Airlines"], [[["decb"], 800]]),
      ],
    },
  };
  const r = CVC.contaPorCia([pl], "cvc_", DECOLAR);
  // comparacao CVC x Decolar intacta
  assert.equal(r.menor_agente, 400);
  assert.equal(r.menor_rival, 450);
  assert.deepEqual(r.por_agente.map((a) => [a.id, a.voos, a.menor]),
    [["decb", 3, 450], ["gtg", 2, 300], ["cvc_", 2, 400], ["zup", 1, 300]]);
  assert.ok(Math.abs(r.por_agente[0].cobertura - 1) < 1e-9);
  assert.equal(r.menor_geral.valor, 300);
  assert.deepEqual(r.menor_geral.agencias.map((a) => a.nome), ["Zupper", "Gotogate"]);   // empate
  assert.equal(r.maior_geral.valor, 1900);
  assert.deepEqual(r.maior_geral.agencias.map((a) => a.nome), ["Gotogate"]);
  const reg = {};
  const mapa = CVC.rotulosDaBusca(r.por_agente, "cvc_", CVC.AGENCIAS, reg);
  const rot = CVC.rotulaTodas(r.por_agente, mapa);
  assert.deepEqual(rot.map((a) => [a.rotulo, a.cor]),
    [["Player 1", "rival"], ["Player 12", null], ["CVC", "cvc"], ["Player 2", "tiffany"]]);
  // o mesmo rotulo em qualquer lista da mesma busca
  assert.deepEqual(CVC.rotulaTodas(r.menor_geral.agencias, mapa).map((a) => a.rotulo), ["Player 2", "Player 12"]);
  assert.deepEqual(CVC.rotulaTodas(r.maior_geral.agencias, mapa).map((a) => a.rotulo), ["Player 12"]);
  assert.deepEqual(reg, {});   // todas do catalogo: nada novo no registro
});

test("Player N fixo pelo catalogo; Decolar e o Player 1; so a CVC com nome real", () => {
  const ags = [{ id: "z", nome: "Zupper" }, { id: "cvc_", nome: "CVC Viagens" }, { id: "dec", nome: "Decolar" },
               { id: "g3", nome: "GOL" }, { id: "mm", nome: "Max Milhas" }, { id: "b", nome: "123milhas" }];
  const m = CVC.rotulosDaBusca(ags, "cvc_", CVC.AGENCIAS, {});
  assert.deepEqual([...m.values()].map((v) => `${v.rotulo}/${v.cor}`),
    ["Player 2/tiffany", "CVC/cvc", "Player 1/rival", "Player 10/gol", "Player 3/maxmilhas", "Player 4/milhas123"]);
  for (const v of m.values()) assert.ok(!/decolar|zupper|milhas|gol/i.test(v.rotulo), v.rotulo);
});

test("agencia fora do catalogo ganha o proximo numero e o mantem nas buscas seguintes", () => {
  const reg = {};
  const b1 = CVC.rotulosDaBusca([{ id: "x", nome: "Nova Agencia" }, { id: "y", nome: "Outra" }], "cvc_", CVC.AGENCIAS, reg);
  assert.deepEqual([...b1.values()].map((v) => v.rotulo), ["Player 24", "Player 25"]);
  assert.deepEqual(reg, { novaagencia: 24, outra: 25 });
  // outra busca, outra ordem, outro id: mesmo numero pelo nome
  const b2 = CVC.rotulosDaBusca([{ id: "k", nome: "Outra" }, { id: "w", nome: "Terceira" }, { id: "j", nome: "Nova Agência" }],
    "cvc_", CVC.AGENCIAS, reg);
  assert.deepEqual([...b2.values()].map((v) => v.rotulo), ["Player 25", "Player 26", "Player 24"]);
});

test("rotulos antigos viram Player N", () => {
  assert.equal(CVC.rotuloAtual("Player - DCL"), "Player 1");
  assert.equal(CVC.rotuloAtual("Concorrente zpr"), "Player 2");
  assert.equal(CVC.rotuloAtual("Player - MXM, Player - GLO"), "Player 3, Player 10");
  assert.equal(CVC.rotuloAtual("Player - QQQ"), "Player - QQQ");     // fora do catalogo: fica
  assert.equal(CVC.rotuloAtual("Concorrente + Barato"), "Concorrente + Barato");
  assert.equal(CVC.rotuloAtual("CVC"), "CVC");
});

test("nome da cia no Kayak acha o nome do mapa de fontes", () => {
  assert.equal(CVC.ciaCanonica("GOL"), "GOL Linhas Aéreas");
  assert.equal(CVC.ciaCanonica("GOL Linhas Aéreas"), "GOL Linhas Aéreas");
  assert.equal(CVC.ciaCanonica("LATAM"), "LATAM Airlines");
  assert.equal(CVC.ciaCanonica("Azul Linhas Aéreas"), "Azul");
  assert.equal(CVC.ciaCanonica("Copa Airlines"), "Copa Airlines");
});

test("motivo de a CVC nao retornar numa companhia", () => {
  const ok = { agenteParticipa: true, logErro: null, temBusca: true };
  const m = (l, ctx = ok) => CVC.motivoSemCvc(Object.assign({ cia: "GOL", voos_agente: 0 }, l), ctx);
  assert.equal(CVC.motivoSemCvc({ cia: "GOL", voos_agente: 3 }, ok), null);           // tem CVC: sem motivo
  assert.equal(m({}, { agenteParticipa: false }).codigo, "nao_participou");
  assert.deepEqual(m({ timeout_ms: 6000, fonte_timeout: "SGOL" }),
    { codigo: "timeout", texto: "Fonte SGOL deu timeout em 6.000 ms no ConectaAS — a oferta não chegou a tempo." });
  assert.equal(m({ fonte_timeout: "SGOL", falha: "GwAereo consulting fail with source SGOL  Detail: 500" }).texto,
    "Fonte SGOL falhou no ConectaAS: GwAereo consulting fail with source SGOL Detail: 500");
  assert.equal(m({ tempo_ms: 2776, fonte: "LAT" }, ok).texto,
    "Fonte LAT respondeu em 2.776 ms, mas a CVC não teve oferta para estes voos no site.");
  assert.equal(m({}, { agenteParticipa: true, logErro: "HTTP 404 no proxy ES" }).codigo, "log_indisponivel");
  assert.equal(m({}, { agenteParticipa: true, temBusca: false }).codigo, "busca_fora_do_log");
  assert.equal(m({ cia: "Copa Airlines" }).codigo, "sem_fonte");
  assert.deepEqual(m({}), { codigo: "nao_consultada", texto: "Fonte SGOL não aparece no log desta busca — não foi consultada." });
});

test("CVC x Player 1 no mesmo voo (caso LATAM: o menor do Player 1 e de outro voo)", () => {
  const pl = {
    itineraries: {
      context: { status: "complete" },
      agents: [{ id: "cvc_", name: "CVC" }, { id: "decb", name: "Decolar" }],
      results: [
        itin("v1", ["LATAM Airlines"], [[["cvc_"], 2552.59], [["decb"], 2592]]),   // o voo da imagem
        itin("v2", ["LATAM Airlines"], [[["decb"], 2028]]),                        // so o Player 1
        itin("v3", ["LATAM Airlines"], [[["cvc_"], 2700], [["decb"], 2650]]),
        itin("v4", ["LATAM Airlines", "GOL Linhas Aéreas"], [[["cvc_"], 2500]]),   // combinado, so a CVC
      ],
    },
  };
  const r = CVC.contaPorCia([pl], "cvc_", DECOLAR);
  const latam = r.por_cia.find((l) => l.cia === "LATAM Airlines");
  // o "menor de cada" junta voos diferentes (como no painel antigo)
  assert.equal(latam.menor_rival, 2028);
  // no mesmo voo: o mais barato da CVC entre os que os dois vendem (v1) e o Player 1 nele
  assert.equal(latam.mesmo_voo.cvc, 2552.59);
  assert.equal(latam.mesmo_voo.rival, 2592);
  assert.ok(Math.abs(latam.mesmo_voo.delta - (2552.59 - 2592) / 2592 * 100) < 1e-9);   // -1,5%
  assert.equal(latam.mesmo_voo.voos, 2);
  assert.deepEqual(latam.mesmo_voo.frente, { cvc: 1, rival: 1, empate: 0 });
  assert.equal(latam.regs, undefined);   // auxiliar nao vaza no resultado
  // GOL: so o voo combinado, que o Player 1 nao vende
  const gol = r.por_cia.find((l) => l.cia === "GOL Linhas Aéreas");
  assert.equal(gol.mesmo_voo.voos, 0);
  assert.equal(gol.mesmo_voo.cvc, null);
  assert.equal(gol.mesmo_voo.delta, null);
  // busca inteira
  assert.equal(r.mesmo_voo.cvc, 2552.59);
  assert.equal(r.mesmo_voo.rival, 2592);
  assert.deepEqual(r.mesmo_voo.cias, ["LATAM Airlines"]);
});

test("link da oferta no mesmo voo (Kayak bookingUrl e Skyscanner items[].url)", () => {
  const kayak = CVC.doKayak({
    status: "complete",
    results: [
      { resultId: "k1", legs: [{ segments: [{ airline: { code: "LA", name: "LATAM" } }] }],
        bookingOptions: [
          { providerInfo: { code: "CVC", displayName: "CVC" }, displayPrice: { price: 900 },
            bookingUrl: { url: "/book/flight?code=abc&h=1" } },
          { providerInfo: { code: "DECOLAR", displayName: "Decolar" }, displayPrice: { price: 950 },
            bookingUrl: { url: "/book/flight?code=def&h=2" } },
          { providerInfo: { code: "DECOLAR", displayName: "Decolar" }, displayPrice: { price: 990 },
            bookingUrl: { url: "/book/flight?code=caro" } },
        ] },
    ],
  });
  const r = CVC.contaPorCia([kayak], "cvc_", DECOLAR);
  assert.equal(r.mesmo_voo.link_cvc, "/book/flight?code=abc&h=1");
  assert.equal(r.mesmo_voo.link_rival, "/book/flight?code=def&h=2");   // o da oferta mais barata
  assert.equal(r.por_cia[0].mesmo_voo.link_rival, "/book/flight?code=def&h=2");
  assert.equal(CVC.linkAbsoluto(r.mesmo_voo.link_cvc, "https://www.kayak.com.br/flights/SAO-RIO/2026-09-17"),
               "https://www.kayak.com.br/book/flight?code=abc&h=1");
  assert.equal(CVC.linkAbsoluto("javascript:alert(1)", "https://www.kayak.com.br/"), null);
  assert.equal(CVC.linkAbsoluto(null, "https://www.kayak.com.br/"), null);

  const sky = { itineraries: { context: { status: "complete" },
    agents: [{ id: "cvc_", name: "CVC" }, { id: "decb", name: "Decolar" }],
    results: [{ id: "s1", legs: [{ carriers: { marketing: [{ name: "GOL Linhas Aéreas" }] } }],
      pricingOptions: [
        { agentIds: ["cvc_"], price: { amount: 500 }, items: [{ url: "/transport_deeplink/cvc" }] },
        { agentIds: ["decb"], price: { amount: 480 }, items: [{ url: "/transport_deeplink/dec" }] },
      ] }] } };
  const s = CVC.contaPorCia([sky], "cvc_", DECOLAR);
  assert.equal(s.mesmo_voo.link_cvc, "/transport_deeplink/cvc");
  assert.equal(s.mesmo_voo.link_rival, "/transport_deeplink/dec");
});

test("link do card do voo no site (Skyscanner config; Kayak sem endereco)", () => {
  const sky = { itineraries: { context: { status: "complete" },
    agents: [{ id: "cvc_", name: "CVC" }, { id: "decb", name: "Decolar" }],
    results: [{ id: "13870-2612200600--32593-0-12712-2612200710|12712-2612271800--32593-0-13870-2612271910",
      legs: [{ carriers: { marketing: [{ name: "GOL Linhas Aéreas" }] } }],
      pricingOptions: [{ agentIds: ["cvc_"], price: { amount: 500 } }, { agentIds: ["decb"], price: { amount: 480 } }] }] } };
  const r = CVC.contaPorCia([sky], "cvc_", DECOLAR);
  const id = r.mesmo_voo.id;
  assert.equal(id, "13870-2612200600--32593-0-12712-2612200710|12712-2612271800--32593-0-13870-2612271910");
  assert.equal(r.por_cia[0].mesmo_voo.id, id);
  assert.equal(CVC.linkDoCard("https://www.skyscanner.com.br/transporte/passagens-aereas/saoa/rioa/261220/261227/?adultsv2=1&cabinclass=economy", id),
    "https://www.skyscanner.com.br/transporte/passagens-aereas/saoa/rioa/261220/261227/config/"
    + "13870-2612200600--32593-0-12712-2612200710%7C12712-2612271800--32593-0-13870-2612271910?adultsv2=1&cabinclass=economy");
  assert.equal(CVC.linkDoCard("https://www.kayak.com.br/flights/SAO-RIO/2026-12-20", "r1"), null);
  assert.equal(CVC.linkDoCard("https://www.skyscanner.com.br/transporte/passagens-aereas/saoa/rioa/261220/", null), null);
  assert.equal(r.mesmo_voo.voos, 1);
});
