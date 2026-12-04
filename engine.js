/* Motor de leitura de extratos PDF (por coordenadas), portado da ferramenta "Conversor PDF para OFX" (Formentin).
   Valores internos em CENTAVOS inteiros. Funções puras: rodam no navegador e no Node (testes). */
(function (root) {
  const pad = (n) => String(n).padStart(2, "0");
  const WORD = /[\p{L}\p{N}_]/u;

  function norm(s) { return String(s).normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().trim(); }

  /* ----------------------------- valores e datas ----------------------------- */
  const MONEY_SRC = "(?:-\\s*|\\()?\\d{1,3}(?:\\.\\d{3})*,\\d{2}\\)?\\s*[CDcd+-]?(?![\\w,])|-?\\d+,\\d{2}\\s*[CDcd+-]?(?![\\w,])";
  // sem lookbehind (Safari antigo): o caractere anterior é conferido à mão
  function moneyAll(s) {
    const re = new RegExp(MONEY_SRC, "g"), out = [];
    let m;
    while ((m = re.exec(s))) {
      if (m.index > 0 && /[\p{L}\p{N}_,]/u.test(s[m.index - 1])) { re.lastIndex = m.index + 1; continue; }
      out.push({ text: m[0], index: m.index, end: m.index + m[0].length });
      if (m[0].length === 0) re.lastIndex++;
    }
    return out;
  }
  function findDate(s, from) {
    const re = /(\d{2}\/\d{2}(?:\/\d{4})?)(?![\d/])/g;
    re.lastIndex = from || 0;
    let m;
    while ((m = re.exec(s))) {
      if (m.index > 0 && /\d/.test(s[m.index - 1])) { re.lastIndex = m.index + 1; continue; }
      return { text: m[0], index: m.index, end: m.index + m[0].length };
    }
    return null;
  }
  function fullMoney(s) { return moneyAll(s).some((x) => x.index === 0 && x.end === s.length); }

  // "1.234,56 D" -> -123456 (centavos). Retorna null se inválido.
  function parseMoney(value) {
    const s = String(value).toUpperCase().replace(/\s|R\$/g, "");
    if (!/^(?:-?\d{1,3}(?:\.\d{3})*,\d{2}|-?\d+,\d{2}|\(\d[\d.]*,\d{2}\))[CD+-]?$/.test(s)) return null;
    const neg = /^[-(]/.test(s) || /[D-]$/.test(s);
    const body = s.replace(/^[()CD+-]+|[()CD+-]+$/g, "").replace(/\./g, "");
    const [i, c] = body.split(",");
    const v = parseInt(i, 10) * 100 + parseInt(c, 10);
    return neg ? -v : v;
  }

  function validDate(y, m, d) { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; }
  function parseDate(value, start, end) {
    value = String(value || "");
    let m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return validDate(+m[1], +m[2], +m[3]) ? value : null;
    const p = value.split("/");
    if (p.length === 3) { const y = +p[2], mo = +p[1], d = +p[0]; return validDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null; }
    if (p.length !== 2 || !start || !end) return null;
    const ya = +start.slice(0, 4), yb = +end.slice(0, 4), c = [];
    for (let y = ya; y <= Math.min(yb, ya + 20); y++) {
      if (!validDate(y, +p[1], +p[0])) continue;
      const iso = `${y}-${pad(+p[1])}-${pad(+p[0])}`;
      if (iso >= start && iso <= end) c.push(iso);
    }
    return c.length === 1 ? c[0] : null;
  }
  const addDays = (iso, n) => { const t = new Date(iso + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

  /* ----------------------------- palavras e linhas ----------------------------- */
  // palavras {text,bbox:[x0,y0,x1,y1] normalizado} -> linhas (agrupa pelo topo, ordena por X)
  function makeLines(words, page, method) {
    const sorted = words.slice().sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
    const buckets = [];
    for (const w of sorted) {
      let b = null;
      for (let i = buckets.length - 1; i >= 0; i--) if (Math.abs(buckets[i][0].bbox[1] - w.bbox[1]) < 0.006) { b = buckets[i]; break; }
      if (!b) buckets.push([w]); else b.push(w);
    }
    return buckets.map((b) => {
      b.sort((x, y) => x.bbox[0] - y.bbox[0]);
      return { text: b.map((w) => w.text).join(" "), bbox: [Math.min(...b.map((w) => w.bbox[0])), Math.min(...b.map((w) => w.bbox[1])), Math.max(...b.map((w) => w.bbox[2])), Math.max(...b.map((w) => w.bbox[3]))], words: b, page, method };
    });
  }

  // itens do pdf.js -> palavras (quebra por espaço; junta pedaços colados, espaços reais têm folga maior que 1 pt)
  function itemsToWords(items, W, H, ox, oy) {
    const raw = [];
    for (const it of items) {
      const str = it.str;
      if (!str || !str.trim()) continue;
      const x = it.transform[4] - ox, y = it.transform[5] - oy;
      const h = it.height || Math.abs(it.transform[3]) || 8;
      const w = it.width || str.length * h * 0.5, n = str.length;
      const re = /\S+/g; let m;
      while ((m = re.exec(str))) {
        raw.push({ text: m[0], x0: x + (w * m.index) / n, x1: x + (w * (m.index + m[0].length)) / n, top: H - (y + h), bottom: H - y });
      }
    }
    raw.sort((a, b) => a.top - b.top || a.x0 - b.x0);
    const merged = [];
    for (const w of raw) {
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(prev.top - w.top) < 1.5 && w.x0 - prev.x1 < 1 && w.x0 >= prev.x0) { prev.text += w.text; prev.x1 = Math.max(prev.x1, w.x1); prev.bottom = Math.max(prev.bottom, w.bottom); }
      else merged.push({ ...w });
    }
    return merged.map((w) => ({ text: w.text, bbox: [w.x0 / W, w.top / H, w.x1 / W, w.bottom / H] }));
  }

  async function readPdfPages(buf, pdfjsLib, password) {
    // isEvalSupported:false = mitigação oficial da CVE-2024-4367
    const doc = await pdfjsLib.getDocument({ data: buf, isEvalSupported: false, enableXfa: false, password: password || undefined }).promise;
    if (doc.numPages > 1000) throw new Error("Limite de 1.000 páginas por arquivo. Divida o PDF.");
    let title = "";
    try { const md = await doc.getMetadata(); title = String((md.info && md.info.Title) || "").slice(0, 512); } catch (e) { /* sem metadados */ }
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const [x0, y0, x1, y1] = page.view, W = x1 - x0, H = y1 - y0;
      const tc = await page.getTextContent();
      const words = itemsToWords(tc.items, W, H, x0, y0);
      const chars = words.reduce((s, w) => s + w.text.length, 0);
      const pg = { number: p, method: "text", lines: makeLines(words, p, "text"), scanned: chars < 20 };
      if (p === 1) pg.document_title = title;
      pages.push(pg);
    }
    return pages;
  }

  /* ----------------------------- metadados ----------------------------- */
  const BANKS = { "756": "Sicoob", "748": "Sicredi", "001": "Banco do Brasil", "104": "Caixa Econômica Federal", "341": "Itaú", "237": "Bradesco", "033": "Santander", "136": "Unicred", "133": "Cresol", "323": "Mercado Pago", "085": "Acentra", "336": "C6 Bank", "208": "BTG Pactual" };
  const ALIASES = [["001", ["BANCO DO BRASIL", "BB RENDE FACIL"]], ["756", ["SICOOB", "BANCO COOPERATIVO DO BRASIL"]], ["748", ["SICREDI"]], ["104", ["CAIXA ECONOMICA FEDERAL", "CAIXA"]],
    ["341", ["ITAU"]], ["237", ["BRADESCO"]], ["033", ["SANTANDER"]], ["136", ["UNICRED"]], ["085", ["ACENTRA"]], ["133", ["CRESOL"]], ["323", ["MERCADO PAGO"]]];

  function cresolGroupedLayout(pages) {
    if (!pages.length) return false;
    const rows = pages[0].lines, text = rows.map((r) => norm(r.text)).join(" ");
    return text.includes("EXTRATO DE CONTA CORRENTE") && text.includes("CONSULTA POSICAO CONSOLIDADA") && rows.some((r) => norm(r.text) === "LANCAMENTOS") && text.includes("SALDO DO DIA");
  }
  function cresolLayout(pages) {
    const p = pages[0]; if (!p) return false;
    return p.lines.some((r) => norm(r.text).includes("EXTRATO CONSOLIDADO DE CONTA CORRENTE")) && p.lines.slice(0, 5).some((h) => norm(h.text).includes("CRESOL"));
  }
  function bbLayout(pages) {
    const head = pages.some((p) => p.lines.some((l) => { const n = norm(l.text); return n.includes("LOTE") && n.includes("DOCUMENTO") && n.includes("HISTORICO"); }));
    return head && pages.some((p) => p.lines.some((l) => /\(\s*[+-]\s*\)\s*$/.test(l.text)));
  }

  /* ----------------------------- identidade (empresa, CPF/CNPJ, agência, conta) ----------------------------- */
  const BANK_CNPJ = ["30306294", "31872495", "02038232", "90400888", "60701190", "60746948", "00360305", "01181521", "00000000", "92702067", "58160789", "62232889"];
  const LABEL_WORDS = /^(EXTRATO|SALDO|PERIODO|DATA\b|COOPERATIVA|BANCO|SISTEMA|PLATAFORMA|INTERNET|CONSULTA|CONTA|AGENCIA|CPF|CNPJ|TIPO|HISTORICO|LANCAMENTOS|RAZAO SOCIAL CNPJ)/;
  function identity(pages) {
    const all = (pages[0] ? pages[0].lines : []).slice(0, 45).map((l) => l.text.normalize("NFC").replace(/\s+/g, " ").trim()).filter(Boolean);
    const cut = all.findIndex((t) => /^\d{2}\/\d{2}(\/\d{2,4})?(?!\d)/.test(t) && /\d,\d{2}(?!\d)/.test(t)); // 1ª linha de lançamento (data + valor)
    const L = cut >= 0 ? all.slice(0, cut) : all; // só o cabeçalho: nunca lançamentos
    const out = { name: "", doc: "", branch: "", account: "" };
    // CPF/CNPJ completo (mascarado com * não vale; CNPJ do próprio banco é ignorado)
    for (const t of L) {
      const m14 = t.match(/(?:^|[^\d.\/-])(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{14})(?!\d)/), m11 = t.match(/(?:^|[^\d.\/-])(\d{3}\.\d{3}\.\d{3}-\d{2})(?!\d)/);
      const hit = m14 ? m14[1] : m11 ? m11[1] : "";
      if (!hit) continue;
      if (!/CNPJ|CPF/i.test(t) && !/\b\d{14}\s+\d{3}\s+\d/.test(t)) continue; // precisa vir rotulado (ou ser a linha de dados do BTG)
      const dg = hit.replace(/\D/g, "");
      if (BANK_CNPJ.includes(dg.slice(0, 8))) continue;
      out.doc = dg; break;
    }
    const okName = (v) => { v = (v || "").replace(/\s+(?:CPF|CNPJ|AG[EÊ]NCIA|AG:|CONTA|PER[IÍ]ODO|COOP)\b.*$/i, "").replace(/\s*[•|].*$/, "").replace(/^[\s\/\-:]+|[\s\/\-:,]+$/g, "").trim(); return v.length >= 3 && /[A-Za-zÀ-ÿ]{3}/.test(v) && !LABEL_WORDS.test(norm(v)) ? v : ""; };
    const tries = [
      (t) => { const m = t.match(/^(?:Nome(?: empresarial)?|Associado|Titular|Cliente|Cooperado(?:\(a\))?|Raz[aã]o social)\s*:\s*(.+)$/i); return m && m[1]; },
      (t) => { const m = t.match(/^Conta(?:\s+corrente)?\s*:?\s*\d[\d.\-]*\s*(?:\/|-)?\s*([A-Za-zÀ-ÿ].+)$/i); return m && m[1]; },
      (t) => { const m = t.match(/^(.+?)\s*[•\-–|]\s*CNPJ\b/i); return m && m[1]; },
      (t) => { const m = t.match(/^(.+?)\s+\d{14}\b/); return m && m[1]; },
      (t) => { const m = t.match(/^(.+?)\s+Ag[êe]ncia\s*:/i); return m && m[1]; },
      (t) => { const m = t.match(/^(.+?)\s*-\s*[\d.\/*-]*\*[\d.\/*-]*$/); return m && m[1]; },
    ];
    outer: for (const f of tries) for (const t of L) { const v = okName(f(t)); if (v) { out.name = v; break outer; } }
    const head = L.join(" | ");
    const bt = L.map((t) => t.match(/\b\d{14}\s+\d{3}\s+(\d{1,5}(?:-\d)?)\s+([\d.\-]+)\s*$/)).find(Boolean);
    if (bt) { out.branch = bt[1]; out.account = bt[2]; }
    else {
      const b = head.match(/Ag[êe]ncia\s*:?\s*(\d+(?:-\d)?)/i) || head.match(/\bAG\s*:\s*(\d+(?:-\d)?)/i) || head.match(/Cooperativa\s*:\s*(\d+(?:-\d)?)/i);
      const al = L.map((t) => t.match(/^Conta(?:\s+(?:corrente|de pagamento))?\s*[:\-]?\s*(\d[\d.\-]*)/i)).find(Boolean);
      const a = al || head.match(/\bConta\s*:\s*(\d[\d.\-]*)/i);
      if (b) out.branch = b[1];
      if (a) out.account = a[1].replace(/[.\-]+$/, "");
    }
    return out;
  }

  function metadataFromPages(pages) {
    const all = pages.flatMap((p) => p.lines);
    const n = norm(all.map((l) => l.text).join("\n"));
    // o cabeçalho vale mais que nomes de bancos citados em PIX/transferências
    const header = pages.slice(0, 2).flatMap((p) => p.lines).filter((l) => l.bbox[1] < 0.22).map((l) => norm(l.text)).join(" ");
    let bank = "";
    for (const [code, names] of ALIASES) if (names.some((nm) => header.includes(nm))) { bank = code; break; }
    if (!bank && header.includes("EXTRATO DE CONTA CORRENTE") && (n.match(/BB RENDE FACIL/g) || []).length >= 2) bank = "001";
    if (!bank && /BTG PACTUAL/.test(n) && /ENTRADAS\s*\/\s*SAIDAS/.test(n)) bank = "208";
    if (!bank && /C6 BANK/.test(n) && header.includes("EXTRATO DA CONTA")) bank = "336";
    if (!bank && /COOP:\s*\d+\s*-\s*AG:\s*\d+/.test(n)) bank = "136";
    if (!bank && pages.length && norm(pages[0].document_title || "").includes("CRESOL") && cresolGroupedLayout(pages)) bank = "133";
    const match = (re) => { const m = n.match(re); return m ? m[1] : ""; };
    const branch = match(/AG[EÊ]NCIA\s*[:\-]?\s*([\d-]+)/);
    const account = match(/CONTA(?:\s+CORRENTE|\s+DE\s+PAGAMENTO)?\s*[:\-]?\s*([\d.]+(?:-[\dA-Z]+)?)/);
    let company = "", fallback = "";
    outer: for (const p of pages) {
      for (const row of p.lines) {
        const raw = row.text.trim();
        if (findDate(raw) && findDate(raw).index === 0) break outer;
        if (findDate(raw) && moneyAll(raw).length) break outer;
        const owner = raw.match(/^(?:TITULAR|CLIENTE|COOPERADO(?:\(A\))?|RAZ[AÃ]O SOCIAL|NOME EMPRESARIAL)\s*:?\s+(.+)$/i);
        const after = raw.match(/^CONTA(?:\s+CORRENTE|\s+DE\s+PAGAMENTO)?\s*:\s*[\d.]+(?:-[\dA-Za-z]+)?\s+(?:-\s*)?(.+)$/i);
        const cand = owner || after;
        if (cand) {
          const value = cand[1].split(/\s+(?:CPF|CNPJ|PER[IÍ]ODO|AG[EÊ]NCIA)\s*[:\-]/i)[0].trim().replace(/^[ -]+|[ -]+$/g, "");
          const aux = /^(?:CPF|CNPJ|AG[EÊ]NCIA|CONTA|PER[IÍ]ODO|SALDO|LIMITE|TIPO)\s*[:\-]/i.test(value);
          const accType = ["CONTA CORRENTE", "CORRENTE", "PESSOA JURIDICA", "PESSOA FISICA"].includes(norm(value));
          if (value && !findDate(value) && !aux && !accType) {
            if (owner) { company = value.slice(0, 200); break outer; }
            if (!fallback) fallback = value.slice(0, 200);
          }
        }
      }
      break; // a identificação vem do cabeçalho inicial
    }
    company = company || fallback;
    let ds;
    const per = n.match(/(?:PERIODO(?:\s+DE)?|DE\s+DATA\s+A\s+DATA|EXTRATO\s+DE)\s*[:\-]?\s*(\d{2}\/\d{2}\/\d{4})\s*(?:A|ATE|[-–])\s*(\d{2}\/\d{2}\/\d{4})/);
    const headTxt = pages.slice(0, 1).flatMap((p) => p.lines).filter((l) => l.bbox[1] < 0.32).map((l) => l.text.replace(/\s*\/\s*/g, "/")).join("\n");
    const per2 = headTxt.match(/(\d{2}\/\d{2}\/\d{4})\s*(?:a|at[eé]|[-–])\s*(\d{2}\/\d{2}\/\d{4})/i);
    if (per) ds = [parseDate(per[1]), parseDate(per[2])];
    else if (per2) ds = [parseDate(per2[1]), parseDate(per2[2])];
    else ds = all.map((l) => { const m = l.text.match(/^\s*(\d{2}\/\d{2}\/\d{4})\b/); return m ? parseDate(m[1]) : null; }).filter(Boolean);
    ds = ds.filter((d) => d && !d.endsWith("-00")).sort();
    const id = identity(pages);
    return { bank, branch: id.branch || branch, account: id.account || account, company: id.name || company, doc: id.doc, start: ds[0] || "", end: ds[ds.length - 1] || "", type: "CHECKING", currency: "BRL" };
  }

  /* ----------------------------- leitura dos lançamentos ----------------------------- */
  const tx = (o) => Object.assign({ date: null, raw_date: "", amount: null, memo: "", raw: "", amount_candidate: null, candidate: false, document: "", balance: null }, o);

  // coluna "Saldo" no cabeçalho da tabela? (então linhas com 2 valores = lançamento + saldo)
  function hasBalanceColumn(pages) {
    return pages.some((p) => p.lines.some((l) => {
      const n = norm(l.text);
      return n.includes("SALDO") && /VALOR|CREDITO|ENTRADAS|DEBITO/.test(n) && !findDate(l.text) && moneyAll(l.text).length === 0;
    }));
  }
  const ORPHAN_SKIP = /EXTRATO|PAGINA|AGENCIA|CONTA|DATA\s|HISTORICO|PERIODO|OUVIDORIA|SAC\b|CNPJ|CPF|ATENDIMENTO|CENTRAL|LIGUE|WWW|HTTP|@|FALE COM|INFORMACOES|SALDO|TOTAL|LANCAMENTOS|^\d+\s*\/\s*\d+$/;
  const dayIso = (raw) => { const m = raw.match(/(\d{2})\/(\d{2})\/(\d{2,4})/); if (!m) return ""; const y = m[3].length === 2 ? "20" + m[3] : m[3]; return parseDate(`${m[1]}/${m[2]}/${y}`) || ""; };

  function parseGeneric(pages, d) {
    const hasBal = hasBalanceColumn(pages), daily = {};
    let last = null, ctxDate = null, ctxRaw = "", buf = [], stopped = false;
    const flushBuf = () => { if (buf.length && last) last.memo = (last.memo + " " + buf.join(" ")).trim(); buf = []; };
    for (const page of pages) {
      flushBuf(); last = null; ctxDate = null; ctxRaw = ""; // não leva a data de uma página para outra
      for (const line of page.lines) {
        // "-R$ 15,00" / "R$ 15,00" -> "-15,00" / "15,00"
        const raw = line.text.replace(/(-?)R\$\s*(?=-?\d)/g, "$1"), n = norm(raw), matches = moneyAll(raw);
        const dmAny = findDate(raw), dm = dmAny && dmAny.index === 0 ? dmAny : null;
        if (stopped) continue;
        if (!matches.length && /^LANCAMENTOS (?:FUTUROS|PENDENTES)/.test(n)) { flushBuf(); last = null; stopped = true; continue; }
        if (dm && /^\d{2}\/\d{2}\/\d{4}\s*(?:A|ATE|-)\s*\d{2}\/\d{2}\/\d{4}/.test(n)) { flushBuf(); last = null; continue; }
        if (!matches.length && /^(?:PERIODO|EMISSAO|EXTRATO|DATA DE EMISSAO)\b/.test(n)) { flushBuf(); last = null; ctxDate = null; ctxRaw = ""; continue; }
        const label = norm(dm ? raw.slice(dm.end) : raw).replace(/^[ :-]+/, "").replace(/^(?:\d+\s+)+(?=\S)/, "").replace(/^S A L D O\b/, "SALDO");
        const isBalance = /^(?:SALDO(?:\s+(?:ANTERIOR|INICIAL|FINAL|ATUAL|DISPONIVEL|BLOQUEADO|DO DIA|EM\b|CONTABIL|DE\s+(?:ABERTURA|FECHAMENTO)|NO\b|-?\d))|LIMITE\b)/.test(label);
        const isTotal = /^TOTAL(?:\s+(?:DE\b|CREDITOS\b|DEBITOS\b|ENTRADAS\b|SAIDAS\b))/.test(label) || (!dm && label.startsWith("TOTAL"));
        if (isBalance || isTotal) {
          flushBuf(); ctxDate = null; ctxRaw = "";
          if (matches.length && isBalance) {
            const val = parseMoney(matches[matches.length - 1].text.trim());
            const keys = ["SALDO ANTERIOR", "SALDO INICIAL", "SALDO FINAL", "SALDO ATUAL", "SALDO DE ABERTURA", "SALDO DE FECHAMENTO", "SALDO NO FINAL"];
            if (keys.some((k) => n.includes(k))) {
              if (!["DISPONIV", "BLOQUE", "APLIC", "LIMITE"].some((k) => n.includes(k))) {
                const initial = /ANTERIOR|INICIAL|ABERTURA/.test(n), key = initial ? "opening" : "closing";
                const weak = !initial && n.includes("SALDO ATUAL") && !n.includes("FINAL");
                if (weak && d.closingStrong) { last = null; continue; }
                if (!initial && !weak) d.closingStrong = true;
                d[key] = val; d[key + "_date"] = dm ? parseDate(dm.text, d.start, d.end) || "" : (initial ? d.start : d.end);
              }
            } else if (/^SALDO\s+EM\b/.test(label) && dayIso(raw) && d.start && dayIso(raw) < d.start && d.opening === null) {
              d.opening = parseMoney(matches[0].text.trim()); d.opening_date = dayIso(raw);
            } else if (/^SALDO\s+(?:CONTABIL\s+)?(?:DO DIA|-?\d)/.test(label) && val !== null) {
              const dt = dm ? parseDate(dm.text, d.start, d.end) : dayIso(raw);
              if (dt) daily[dt] = val;
            }
          }
          last = null; continue;
        }
        if (dm && raw.trim() === dm.text) { flushBuf(); ctxRaw = dm.text; ctxDate = parseDate(ctxRaw, d.start, d.end); last = null; continue; }
        const malformed = () => { for (const m of raw.matchAll(/\S*,\d{2}(?!\d)/g)) if (!fullMoney(m[0].trim())) return true; return false; };
        if (dm && !matches.length && !/,\d{2}(?!\d)/.test(raw)) {
          const t = raw.trim();
          if (t.length <= 90 && !/^\d{2}\/\d{2}(\/\d{4})?,?\s+\d{2}:\d{2}(:\d{2})?(\s+(?:Banco|BANCO)\b.*)?$/.test(t) && !/^\d{2}\/\d{2}\/\d{4},/.test(t) && !ORPHAN_SKIP.test(n) && (last || d.transactions.length)) buf.push(t);
          continue;
        }
        if (dm) {
          const dt = parseDate(dm.text, d.start, d.end);
          let amtM = null, balM = null;
          if (hasBal && matches.length >= 2) { amtM = matches[matches.length - 2]; balM = matches[matches.length - 1]; }
          else if (matches.length === 1) amtM = matches[0];
          let amount = null, cand = null, balance = null;
          if (amtM && !malformed()) {
            const token = amtM.text.trim(), v = parseMoney(token);
            if (v !== null) cand = Math.abs(v);
            if (/[CDcd+-]$/.test(token) || /^[-(]/.test(token)) amount = v;
            if (balM) balance = parseMoney(balM.text.trim());
          }
          let memo = raw.slice(dm.end, (amtM || matches[0] || { index: raw.length }).index).trim()
            .replace(/^\d{2}\/\d{2}(?:\/\d{2,4})?\s+(?=\S)/, "").replace(/^(?:\d+\s+){3}(?=[^\d\s])/, "");
          if (memo === "" && buf.length) { memo = buf.join(" "); buf = []; } else flushBuf();
          last = tx({ date: dt, raw_date: dm.text, amount, memo, raw, amount_candidate: cand, balance });
          d.transactions.push(last); ctxDate = dt; ctxRaw = dm.text;
        } else if (matches.length) {
          flushBuf();
          if (hasBal) { last = null; continue; } // documentos com coluna Saldo: toda linha de lançamento começa com data
          let value = null, mag = null;
          if (matches.length === 1 && !malformed()) {
            const token = matches[0].text.trim(), v = parseMoney(token);
            if (v !== null) { mag = Math.abs(v); if (/[CDcd+-]$/.test(token) || /^[-(]/.test(token)) value = v; }
          }
          d.transactions.push(tx({ date: ctxDate, raw_date: ctxRaw, amount: value, amount_candidate: mag, memo: raw.slice(0, matches[0].index).trim() || raw, raw, candidate: true }));
          last = null;
        } else if (raw.trim() && raw.trim().length <= 90 && !ORPHAN_SKIP.test(n) && (last || d.transactions.length)) {
          buf.push(raw.trim());
        }
      }
    }
    flushBuf();
    if (d.closing === null) {
      const days = Object.keys(daily).sort();
      if (days.length) { d.closing = daily[days[days.length - 1]]; d.closing_date = d.end || days[days.length - 1]; }
    }
    d.daily = daily;
    d.signConv = signConvention(d.transactions);
    applyBalanceChain(d);
    return d;
  }

  // Usa a coluna "Saldo" corrida: define o sinal de cada lançamento pela variação do saldo e deduz saldo inicial/final.
  // só as saídas trazem sinal (ou só as entradas): o valor sem sinal é o oposto. 0 = sem convenção clara.
  function signConvention(T) {
    const ex = T.filter((t) => t.amount !== null && !t.candidate);
    const neg = ex.filter((t) => t.amount < 0).length, pos = ex.filter((t) => t.amount > 0).length;
    return neg >= 3 && pos === 0 ? 1 : pos >= 3 && neg === 0 ? -1 : 0;
  }
  function applyBalanceChain(d) {
    const T = d.transactions.filter((t) => !(d.start && d.end && t.date && (t.date < d.start || t.date > d.end)));
    let asc = 0, desc = 0;
    for (let i = 0; i + 1 < T.length; i++) {
      const a = T[i], b = T[i + 1];
      if (a.balance == null || b.balance == null || a.amount_candidate == null || b.amount_candidate == null) continue;
      const delta = Math.abs(b.balance - a.balance);
      if (delta === b.amount_candidate) asc++;
      if (delta === a.amount_candidate) desc++;
    }
    if (!asc && !desc && d.opening === null) return;
    const isAsc = asc >= desc, prevOf = (i) => (isAsc ? T[i - 1] : T[i + 1]);
    for (let i = 0; i < T.length; i++) {
      const t = T[i];
      if (t.balance == null || t.amount_candidate == null) continue;
      const p = prevOf(i);
      let before = p && p.balance != null ? p.balance : (!p && d.opening != null && isAsc ? d.opening : null);
      if (before === null) continue;
      const delta = t.balance - before;
      if (Math.abs(delta) === t.amount_candidate) t.amount = delta;
    }
    const first = isAsc ? T[0] : T[T.length - 1], lastT = isAsc ? T[T.length - 1] : T[0];
    const conv = d.signConv;
    if (first && first.amount === null && first.amount_candidate !== null && conv) first.amount = conv * first.amount_candidate;
    if (d.opening === null && first && first.balance != null && first.amount != null) { d.opening = first.balance - first.amount; d.opening_date = d.start; }
    if (d.closing === null && lastT && lastT.balance != null) { d.closing = lastT.balance; d.closing_date = d.end; }
  }

  function parseCresolGrouped(pages, d) {
    d.model = "Cresol - extrato por dia"; const daily = {};
    let active = false, stopped = false, current = null;
    const signed = /^(.*?)\s+([+-])\s*R\$\s*(.*?)\s*$/, heading = /^(\d{2}\/\d{2}\/\d{4})(?:\s+(Saldo do dia:.*))?$/i;
    if (!d.company) {
      const rows = pages[0].lines;
      for (let i = 1; i < rows.length; i++) {
        if (rows[i].bbox[1] < 0.15 && /AGENCIA\s*:/.test(norm(rows[i].text)) && norm(rows[i].text).includes("CONTA")) {
          const owner = rows[i - 1].text.trim();
          if (!/^(CRESOL|EXTRATO|CONSULTA)/.test(norm(owner))) d.company = owner;
          break;
        }
      }
    }
    for (const page of pages) {
      for (const row of page.lines) {
        let raw = row.text.trim(), n = norm(raw);
        if (n === "LANCAMENTOS") { active = true; continue; }
        if (/^(TOTALIZADORES|LANCAMENTOS FUTUROS)/.test(n)) stopped = true;
        if (stopped || !active) continue;
        const hm = raw.match(heading);
        if (hm) { current = parseDate(hm[1]); raw = hm[2] || ""; n = norm(raw); if (!raw) continue; }
        const m = raw.match(signed);
        if (!m) continue;
        const memo = m[1].trim(), value = parseMoney((m[2] === "-" ? "-" : "") + m[3]);
        if (n.startsWith("SALDO ANTERIOR")) { d.opening = value; d.opening_date = d.start; active = false; continue; }
        if (n.startsWith("SALDO DO DIA")) { if (current && value !== null) daily[current] = value; continue; }
        if (!current || (d.start && current < d.start) || (d.end && current > d.end)) continue;
        d.transactions.push(tx({ date: current, raw_date: row.text, amount: value, memo, raw: row.text, amount_candidate: value === null ? null : Math.abs(value) }));
      }
    }
    const days = Object.keys(daily).sort();
    if (days.length) { const day = days[days.length - 1]; d.closing = daily[day]; d.closing_date = d.end || day; }
    d.transactions.sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
    return d;
  }

  function parseCresol(pages, d) {
    const pattern = /^(\d{2}\/\d{2}\/\d{4})\s+(.+?)\s+(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})\s+([CD])\s*$/i;
    d.model = "Cresol - extrato consolidado"; let stopped = false;
    for (const page of pages) {
      let active = false;
      for (const line of page.lines) {
        const raw = line.text.trim(), n = norm(raw);
        if (n.includes("LANCAMENTOS FUTUROS/PENDENTES")) { stopped = true; break; }
        if (stopped) break;
        if (n.includes("DATA MOVIMENTO") && n.includes("LANCAMENTO") && n.includes("VALOR")) { active = true; continue; }
        if (!active) continue;
        if (/^\(=\)SALDO\s*:/i.test(raw)) {
          const sm = raw.match(/(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})\s+([CD])\s*$/i);
          if (sm) { d.closing = parseMoney(sm[1] + " " + sm[2]); d.closing_date = d.end; }
          active = false; continue;
        }
        const m = raw.match(pattern);
        if (!m) continue;
        const dt = parseDate(m[1]), memo = m[2].trim();
        if (dt === null || (d.start && dt < d.start) || (d.end && dt > d.end)) continue;
        const val = parseMoney(m[3] + " " + m[4]);
        if (norm(memo).startsWith("SALDO ANTERIOR")) { if (d.opening === null) { d.opening = val; d.opening_date = d.start; } continue; }
        d.transactions.push(tx({ date: dt, raw_date: m[1], amount: val, memo, raw, amount_candidate: Math.abs(val) }));
      }
    }
    return d;
  }

  function bbSigned(raw) {
    const re = /(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})\s*\(([+-])\)\s*$/g; let m;
    while ((m = re.exec(raw))) { if (m.index > 0 && /\d/.test(raw[m.index - 1])) { re.lastIndex = m.index + 1; continue; } return { index: m.index, value: parseMoney(m[1] + (m[2] === "-" ? " D" : " C")) }; }
    return null;
  }
  function parseBB(pages, d) {
    d.model = "Banco do Brasil";
    let pending = null, carry = [], balanceDate = null;
    const dateLine = /^\s*(\d{2}\/\d{2}\/\d{4})(?:\s+(.*))?$/;
    const flush = () => {
      if (pending && pending.amount !== null && pending.date) { pending.memo = pending._parts.join(" ").trim(); delete pending._parts; d.transactions.push(pending); }
      pending = null;
    };
    for (const page of pages) {
      for (const line of page.lines) {
        const raw = line.text.trim(), n = norm(raw);
        if (!raw) continue;
        if (n.replace(/ /g, "").startsWith("SALDO")) {
          flush(); carry = [];
          const sm = bbSigned(raw);
          if (sm && n.startsWith("SALDO ANTERIOR")) d.opening = sm.value;
          else if (sm && balanceDate) { d.closing = sm.value; d.closing_date = balanceDate; }
          continue;
        }
        if (/^(EXTRATO DE CONTA|CLIENTE |AGENCIA:|LANCAMENTOS|DIA LOTE|TOTAL APLICACOES|\* SALDOS|SUJEITOS A)/.test(n)) continue;
        const m = raw.match(dateLine);
        if (m) {
          const ds = m[1];
          if (ds === "00/00/0000") { flush(); continue; }
          const dt = parseDate(ds); if (!dt) continue;
          const suffix = m[2] || "";
          if (norm(suffix).includes("SALDO")) { flush(); continue; }
          flush(); balanceDate = dt;
          pending = tx({ date: dt, raw_date: ds, raw, _parts: carry.concat(suffix ? [suffix] : []) }); carry = [];
          continue;
        }
        if (n.includes("SALDO DO DIA") || n.startsWith("SALDO ANTERIOR")) {
          flush();
          if (n.startsWith("SALDO ANTERIOR")) { const sm = bbSigned(raw); if (sm) d.opening = sm.value; }
          continue;
        }
        if (pending === null) { if (n === "TRANSFERENCIA RECEBIDA") carry = [raw]; continue; }
        const ms = bbSigned(raw);
        if (ms) {
          const fields = raw.slice(0, ms.index).trim().split(/\s+/).filter(Boolean);
          let extra;
          if (fields.length && /^\d+$/.test(fields[0]) && (fields[0].length === 4 || fields[0].length === 5)) {
            if (fields.length > 1 && /^\d+$/.test(fields[1])) { pending.document = fields[1]; extra = fields.slice(2).join(" "); }
            else extra = fields.slice(1).join(" ");
          } else extra = raw.slice(0, ms.index).trim();
          if (extra && !["SALDO", "SALDO DO DIA"].includes(norm(extra))) pending._parts.push(extra);
          pending.amount = ms.value; pending.amount_candidate = Math.abs(ms.value);
        } else if (!/^(AGENCIA|CONTA|HISTORICO)/.test(n)) pending._parts.push(raw);
      }
      flush();
    }
    if (d.transactions.length) {
      const ds = d.transactions.map((t) => t.date);
      d.start = ds.slice().sort()[0];
      const closing = pages.flatMap((p) => p.lines).map((l) => l.text.match(/^(\d{2}\/\d{2}\/\d{4})\s+S\s*A\s*L\s*D\s*O/i)).filter(Boolean).map((m) => parseDate(m[1])).filter(Boolean);
      d.end = ds.concat(closing, d.closing_date ? [d.closing_date] : []).sort().pop();
      if (d.opening !== null) d.opening_date = d.start;
    }
    return d;
  }

  function parsePages(pages, metadata) {
    const meta = Object.assign(metadataFromPages(pages), metadata || {});
    const d = Object.assign({}, meta, { transactions: [], opening: null, closing: null, opening_date: "", closing_date: "", model: "Leitor genérico" });
    if (meta.bank === "133" && cresolLayout(pages)) return parseCresol(pages, d);
    if (meta.bank === "133" && cresolGroupedLayout(pages)) return parseCresolGrouped(pages, d);
    if (meta.bank === "001" && bbLayout(pages)) return parseBB(pages, d);
    return parseGeneric(pages, d);
  }

  /* ----------------------------- conferência de saldo ----------------------------- */
  // Converte para itens do FinForme (valor em reais) e confere: saldo inicial + movimentos − saldo final.
  const NEG_WORDS = /(pix\s*(enviado|enviada|pago|transf)|pagamento|pagto|compra|d[eé]bito|saque|tarifa|taxa|boleto|transfer[eê]ncia\s*(enviada|para)|ted\s*enviada|iof|juros|anuidade)/i;
  const POS_WORDS = /(pix\s*(recebido|recebida)|cr[eé]dito|dep[oó]sito|recebid|estorno|rendimento|sal[aá]rio|transfer[eê]ncia\s*(recebida|de)|ted\s*recebida)/i;

  function toResult(d, fallbackYear) {
    const items = []; let unreadable = 0, outside = 0;
    const unsignedSign = d.signConv !== undefined ? d.signConv : signConvention(d.transactions);
    for (const t of d.transactions) {
      let date = t.date;
      if (!date && t.raw_date && fallbackYear) { const p = t.raw_date.split("/"); if (p.length >= 2) date = parseDate(`${p[0]}/${p[1]}/${p[2] || fallbackYear}`); }
      if (!date) { if (!t.candidate) unreadable++; continue; }
      if (d.start && d.end && (date < d.start || date > d.end)) { outside++; continue; }
      let cents = t.amount, uncertain = false;
      if (cents === null) {
        if (t.amount_candidate === null) { unreadable++; continue; }
        const mag = t.amount_candidate;
        if (unsignedSign) { items.push({ date, desc: (t.memo || "Lançamento").replace(/\s+/g, " ").trim() || "Lançamento", value: (unsignedSign * mag) / 100, cents: unsignedSign * mag, fitid: "", doc: t.document || "", uncertain: false }); continue; }
        if (POS_WORDS.test(t.memo)) cents = mag; else if (NEG_WORDS.test(t.memo)) cents = -mag; else { cents = -mag; }
        uncertain = true;
      }
      items.push({ date, desc: (t.memo || "Lançamento").replace(/\s+/g, " ").trim() || "Lançamento", value: cents / 100, cents, fitid: "", doc: t.document || "", uncertain });
    }
    if (d.opening === null && d.daily && Object.keys(d.daily).length && items.length) {
      const d1 = Object.keys(d.daily).sort()[0];
      d.opening = d.daily[d1] - items.filter((i) => i.date <= d1).reduce((s, i) => s + i.cents, 0); d.opening_date = d.start;
    }
    // conferência
    const check = { status: "sem-saldo", opening: d.opening, closing: d.closing, delta: 0, flipped: 0 };
    const comparable = d.start && d.end && (d.opening_date || d.start) >= addDays(d.start, -1) && (d.opening_date || d.start) <= d.start && (d.closing_date || d.end) === d.end;
    if (d.opening !== null && d.closing !== null && comparable) {
      const sum = () => items.reduce((s, i) => s + i.cents, 0);
      let delta = d.opening + sum() - d.closing;
      if (delta === 0) check.status = "ok";
      else {
        // tenta achar UM conjunto de sinais presumidos que feche o saldo
        const unc = items.filter((i) => i.uncertain);
        if (unc.length && unc.length <= 18) {
          const target = delta / 2; let found = null, count = 0;
          for (let mask = 1; mask < 1 << unc.length && count < 2; mask++) {
            let s = 0; for (let i = 0; i < unc.length; i++) if (mask & (1 << i)) s += unc[i].cents;
            if (s === target) { found = mask; count++; }
          }
          if (count === 1) {
            for (let i = 0; i < unc.length; i++) if (found & (1 << i)) { unc[i].cents = -unc[i].cents; unc[i].value = unc[i].cents / 100; unc[i].uncertain = false; check.flipped++; }
            delta = d.opening + sum() - d.closing;
          }
        }
        check.delta = delta;
        check.status = delta === 0 ? "ajustado" : "diferenca";
      }
    }
    return { kind: "banco", items, meta: { bank: d.bank, bankName: BANKS[d.bank] || "", branch: d.branch, account: d.account, company: d.company, doc: d.doc || "", start: d.start, end: d.end, model: d.model }, check, unreadable, outside, lineCount: 0 };
  }

  async function parsePdfEngine(buf, pdfjsLib, fallbackYear, password) {
    const pages = await readPdfPages(buf, pdfjsLib, password);
    const d = parsePages(pages);
    const res = toResult(d, fallbackYear);
    res.lineCount = pages.reduce((s, p) => s + p.lines.length, 0);
    res.scanned = pages.length > 0 && pages.every((p) => p.scanned);
    return res;
  }

  root.MMEngine = { identity, norm, parseMoney, parseDate, makeLines, itemsToWords, readPdfPages, metadataFromPages, parsePages, toResult, parsePdfEngine, BANKS };
  if (typeof module !== "undefined") module.exports = root.MMEngine;
})(typeof window !== "undefined" ? window : globalThis);
