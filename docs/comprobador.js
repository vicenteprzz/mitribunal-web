/* Mi Tribunal · Comprobador de formato de la programación (Comunitat Valenciana)
 * Analiza el PDF en el navegador con pdf.js: el documento no sale del ordenador.
 * Funciona en navegador (window.pdfjsLib) y en Node (para pruebas).
 */
(function (root) {
  "use strict";

  const REGLAS = {
    "2027": {
      nombre: "Borrador de la convocatoria de 2027",
      fuentes: ["times", "timesnewroman", "timesnewromanps", "timesroman", "tinos", "liberationserif", "nimbusroman"],
      fuenteTexto: "Times New Roman o Times",
      maxPaginas: 60, anexosIncluidos: true,
      tamMin: 12, tamMinTablas: 10,
      enlaces: "Solo se permiten en la webgrafía de la bibliografía",
    },
    "2025": {
      nombre: "Convocatoria de 2025 (Orden 1/2025)",
      fuentes: ["arial", "arialmt", "liberationsans", "arimo", "helvetica"],
      fuenteTexto: "Arial",
      maxPaginas: 60, anexosIncluidos: false, maxAnexos: 15,
      tamMin: 12, tamMinTablas: 10,
      enlaces: "No se permiten",
    },
  };
  const PENALIZACION = 0.16, PENALIZACION_MAX = 1;
  const A4 = { w: 595.28, h: 841.89 };

  function limpiaFuente(n) {
    return String(n || "").replace(/^[A-Z]{6}\+/, "").toLowerCase()
      .replace(/[-_,\s]?(bold|italic|oblique|regular|bolditalic|semibold|light|medium|black|psmt|mt|ps)+$/g, "")
      .replace(/[-_,\s]/g, "");
  }
  function esFuentePermitida(n, regla) {
    const f = limpiaFuente(n);
    if (!f) return true;
    if (/symbol|wingding|math|cambria ?math|stix|dejavu ?math|zapf|webdings|emoji/.test(f)) return true; // símbolos y fórmulas
    return regla.fuentes.some(p => f.startsWith(p));
  }
  function mediana(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  const r1 = x => Math.round(x * 10) / 10;

  async function analizar(pdfjsLib, datos, opciones) {
    const regla = REGLAS[(opciones && opciones.reglas) || "2027"];
    const tamBytes = datos.byteLength || datos.length;
    const pdf = await pdfjsLib.getDocument({ data: datos, isEvalSupported: false, disableFontFace: true }).promise;
    const n = pdf.numPages;

    const fuentesChars = new Map();      // nombre de fuente → nº caracteres
    const tamChars = new Map();          // tamaño redondeado → nº caracteres
    let charsTotal = 0, charsComprimidos = 0, charsMenor10 = 0, charsMenor12 = 0;
    const ratiosInterlineado = [];
    const paginasNoA4 = [], enlaces = [];
    const textosPagina = [];
    const paginasLetraPequena = new Map();

    for (let p = 1; p <= n; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const w = Math.min(vp.width, vp.height), h = Math.max(vp.width, vp.height);
      if (Math.abs(w - A4.w) > 6 || Math.abs(h - A4.h) > 6) paginasNoA4.push(p);

      // Nombres reales de las fuentes (los resuelve getOperatorList)
      try { await page.getOperatorList(); } catch (e) { /* sin fuentes */ }
      const tc = await page.getTextContent();
      const nombreReal = {};
      for (const id of Object.keys(tc.styles || {})) {
        let nombre = null;
        try { const fo = page.commonObjs.get(id); nombre = fo && (fo.name || fo.loadedName); } catch (e) { /* no resuelta */ }
        nombreReal[id] = nombre || (tc.styles[id] && tc.styles[id].fontFamily) || id;
      }

      const lineas = [];
      let textoPag = "";
      for (const it of tc.items) {
        const s = (it.str || "");
        textoPag += s + (it.hasEOL ? "\n" : " ");
        const chars = s.replace(/\s/g, "").length;
        if (!chars) continue;
        const [a, b, c, d, , y] = it.transform;
        const sy = Math.hypot(c, d), sx = Math.hypot(a, b);
        const tam = Math.round(sy * 2) / 2;
        if (!tam) continue;
        charsTotal += chars;
        const fn = nombreReal[it.fontName] || it.fontName;
        fuentesChars.set(fn, (fuentesChars.get(fn) || 0) + chars);
        tamChars.set(tam, (tamChars.get(tam) || 0) + chars);
        if (sy > 0 && sx / sy < 0.93) charsComprimidos += chars;
        if (tam < 9.75) { charsMenor10 += chars; paginasLetraPequena.set(p, (paginasLetraPequena.get(p) || 0) + chars); }
        if (tam < 11.75) charsMenor12 += chars;
        lineas.push({ y: Math.round(y * 2) / 2, tam, chars });
      }
      textosPagina.push(textoPag);

      // Interlineado: distancia entre líneas consecutivas de texto corrido (tamaño ≥ 9.5)
      const porY = new Map();
      for (const l of lineas) if (l.tam >= 9.5) {
        const k = l.y; const prev = porY.get(k); porY.set(k, { y: k, tam: Math.max(prev ? prev.tam : 0, l.tam), chars: (prev ? prev.chars : 0) + l.chars });
      }
      const ys = [...porY.values()].filter(l => l.chars >= 25).sort((u, v) => v.y - u.y);
      for (let i = 1; i < ys.length; i++) {
        const gap = ys[i - 1].y - ys[i].y, tam = ys[i].tam;
        if (gap > 0 && gap < tam * 2.4) ratiosInterlineado.push(gap / tam);
      }

      const anots = await page.getAnnotations();
      for (const an of anots) if (an.subtype === "Link" && (an.url || an.unsafeUrl)) enlaces.push({ pagina: p, url: an.url || an.unsafeUrl });
    }

    // ---- Resultados ----
    const res = [];
    const add = (id, estado, titulo, detalle, penaliza) => res.push({ id, estado, titulo, detalle, penaliza: !!penaliza });

    // Tamaño del archivo
    const mb = tamBytes / 1048576;
    add("tamano", mb <= 25 ? "ok" : "mal", "Tamaño del PDF", `${r1(mb)} MB (máximo 25 MB).`, false);

    // Páginas
    const sinPortada = n - 1;
    if (regla.anexosIncluidos) {
      add("paginas", sinPortada <= regla.maxPaginas ? "ok" : "mal", "Extensión",
        `${n} páginas en total: ${sinPortada} sin contar la portada. Máximo ${regla.maxPaginas} con anexos e índice incluidos.` +
        (sinPortada > regla.maxPaginas ? ` Las ${sinPortada - regla.maxPaginas} páginas que sobran no se valorarían.` : ""), false);
    } else {
      add("paginas", sinPortada <= regla.maxPaginas + regla.maxAnexos ? "aviso" : "mal", "Extensión",
        `${n} páginas en total. Máximo ${regla.maxPaginas} sin contar portada, índice ni anexos, y los anexos no pueden pasar de ${regla.maxAnexos}. Compruébalo a mano: no podemos saber dónde empiezan los anexos.`, false);
    }

    // A4
    add("a4", paginasNoA4.length ? "mal" : "ok", "Formato DIN-A4",
      paginasNoA4.length ? `Páginas que no son A4: ${paginasNoA4.slice(0, 15).join(", ")}${paginasNoA4.length > 15 ? "…" : ""}.` : "Todas las páginas son DIN-A4.", paginasNoA4.length > 0);

    // Tipo de letra
    const fuentes = [...fuentesChars.entries()].sort((a, b) => b[1] - a[1]);
    const malas = fuentes.filter(([f]) => !esFuentePermitida(f, regla));
    const charsMalas = malas.reduce((s, [, c]) => s + c, 0);
    const pctMalas = charsTotal ? charsMalas / charsTotal : 0;
    const nombreBonito = f => String(f).replace(/^[A-Z]{6}\+/, "");
    if (!charsTotal) {
      add("fuente", "aviso", "Tipo de letra", "No hemos podido leer texto en el PDF. ¿Es un documento escaneado? Exporta tu programación a PDF desde Word o Google Docs.", false);
    } else {
      add("fuente", pctMalas > 0.02 ? "mal" : (malas.length ? "aviso" : "ok"), "Tipo de letra",
        `Exigida: ${regla.fuenteTexto}. ` + (malas.length
          ? `El ${Math.round(pctMalas * 100)} % del texto usa otra letra: ${malas.slice(0, 4).map(([f]) => nombreBonito(f)).join(", ")}.`
          : `Todo el texto usa la letra correcta (${fuentes.slice(0, 2).map(([f]) => nombreBonito(f)).join(", ")}).`), pctMalas > 0.02);
    }

    // Tamaño de letra
    const pctMenor12 = charsTotal ? charsMenor12 / charsTotal : 0, pctMenor10 = charsTotal ? charsMenor10 / charsTotal : 0;
    const tamPrincipal = [...tamChars.entries()].sort((a, b) => b[1] - a[1])[0];
    if (charsTotal) {
      const pagsPeq = [...paginasLetraPequena.entries()].filter(([, c]) => c > 40).map(([p]) => p);
      let estado = "ok", det = `Tamaño más usado: ${tamPrincipal ? tamPrincipal[0] : "?"} pt.`;
      if (pctMenor10 > 0.01) { estado = "mal"; det += ` Hay texto por debajo de 10 pt (el mínimo incluso en tablas) en las páginas ${pagsPeq.slice(0, 12).join(", ")}.`; }
      else if (pctMenor12 > 0.5) { estado = "mal"; det += ` El ${Math.round(pctMenor12 * 100)} % del texto está por debajo de 12 pt: el cuerpo del texto debe ir a 12.`; }
      else if (pctMenor12 > 0.15) { estado = "aviso"; det += ` El ${Math.round(pctMenor12 * 100)} % del texto está por debajo de 12 pt. Solo se admite en tablas y gráficos (mínimo 10).`; }
      else det += " El cuerpo del texto cumple los 12 pt.";
      add("tamletra", estado, "Tamaño de letra", det, estado === "mal");
    }

    // Letra comprimida
    const pctComp = charsTotal ? charsComprimidos / charsTotal : 0;
    add("comprimida", pctComp > 0.02 ? "mal" : "ok", "Letra comprimida",
      pctComp > 0.02 ? `El ${Math.round(pctComp * 100)} % del texto tiene la letra estrechada horizontalmente.` : "No se detecta letra comprimida.", pctComp > 0.02);

    // Interlineado
    if (ratiosInterlineado.length > 20) {
      const med = mediana(ratiosInterlineado);
      const pctSencillo = ratiosInterlineado.filter(r => r < 1.38).length / ratiosInterlineado.length;
      let estado = "ok", det = `Interlineado medio estimado: ${r1(med / 1.15)} (exigido: 1,5).`;
      if (med < 1.38) { estado = "mal"; det += " El cuerpo del texto parece tener interlineado sencillo."; }
      else if (pctSencillo > 0.35) { estado = "aviso"; det += ` Alrededor del ${Math.round(pctSencillo * 100)} % de las líneas parecen ir a interlineado sencillo. Solo se permite en tablas y gráficos.`; }
      add("interlineado", estado, "Interlineado", det + " Es una estimación.", estado === "mal");
    } else {
      add("interlineado", "aviso", "Interlineado", "No hay suficiente texto corrido para estimarlo.", false);
    }

    // Enlaces
    if (enlaces.length) {
      const pags = [...new Set(enlaces.map(e => e.pagina))];
      const soloFinal = regla.anexosIncluidos && pags.every(p => p >= n - 3);
      add("enlaces", soloFinal ? "aviso" : "mal", "Hipervínculos",
        `${enlaces.length} enlace(s) en las páginas ${pags.slice(0, 12).join(", ")}. ${regla.enlaces}.` + (soloFinal ? " Parecen estar en la bibliografía; compruébalo." : ""), !soloFinal);
    } else add("enlaces", "ok", "Hipervínculos", "No hay enlaces activos.", false);

    // Portada
    const portada = (textosPagina[0] || "").replace(/\s+/g, " ");
    const tieneDNI = /\b[XYZ]?\d{7,8}[\s-]?[A-HJ-NP-TV-Z]\b/i.test(portada) || /\bDNI\b|\bNIE\b/i.test(portada);
    const tieneEsp = /especialidad|especialitat/i.test(portada);
    const tieneCuerpo = /cuerpo|cos\b|enseñanza secundaria|ensenyament secundari|profesor|professor/i.test(portada);
    const faltan = [!tieneDNI && "DNI", !tieneEsp && "especialidad", !tieneCuerpo && "cuerpo"].filter(Boolean);
    add("portada", faltan.length ? "aviso" : "ok", "Portada",
      faltan.length ? `No encontramos en la primera página: ${faltan.join(", ")}. Debe llevar DNI, nombre y apellidos, cuerpo y especialidad.` : "La portada parece incluir DNI, cuerpo y especialidad. Comprueba también el nombre y los apellidos.", faltan.length > 0);

    // Situaciones de aprendizaje
    const todo = textosPagina.join("\n");
    const nums = new Set();
    const re = /(?:situaci[oó]n(?:es)?\s+de\s+aprendizaje|situaci[oó]\s+d[’'`]?\s*aprenentatge|\bSA)\s*(?:n[º°o]\.?\s*)?(\d{1,2})\b/gi;
    let m; while ((m = re.exec(todo))) { const k = +m[1]; if (k >= 1 && k <= 20) nums.add(k); }
    let consecutivas = 0; while (nums.has(consecutivas + 1)) consecutivas++;
    add("sa", consecutivas >= 6 ? "ok" : (consecutivas ? "mal" : "aviso"), "Mínimo de 6 situaciones de aprendizaje",
      consecutivas >= 6 ? `Encontramos numeradas de la 1 a la ${consecutivas}. Recuerda que deben estar desarrolladas, no solo enumeradas.`
        : consecutivas ? `Solo encontramos numeradas de la 1 a la ${consecutivas}. Con menos de 6 situaciones de aprendizaje desarrolladas, la prueba se invalida.`
          : "No hemos podido identificar las situaciones de aprendizaje numeradas (por ejemplo, \"SA 1\" o \"Situación de aprendizaje 1\"). Compruébalo: con menos de 6 desarrolladas, la prueba se invalida.", false);

    const fallos = res.filter(r => r.penaliza).length;
    const penalizacion = Math.min(PENALIZACION_MAX, Math.round(fallos * PENALIZACION * 100) / 100);
    return { reglas: regla.nombre, paginas: n, resultados: res, penalizacionEstimada: penalizacion, fuentes: fuentes.slice(0, 6).map(([f, c]) => ({ fuente: nombreBonito(f), caracteres: c })) };
  }

  const api = { analizar, REGLAS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Comprobador = api;
})(typeof window !== "undefined" ? window : globalThis);
