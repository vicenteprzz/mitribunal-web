/* Mi Tribunal · Comprobador de formato de la programación (varias comunidades)
 * Analiza el PDF en el navegador con pdf.js: el documento no sale del ordenador.
 * Funciona en navegador (window.pdfjsLib) y en Node (para pruebas).
 */
(function (root) {
  "use strict";

  const TIMES = ["times", "timesnewroman", "timesnewromanps", "timesroman", "tinos", "liberationserif", "nimbusroman"];
  const ARIAL = ["arial", "arialmt", "liberationsans", "arimo", "helvetica"];

  const REGLAS = {
    "cv2027": {
      nombre: "Comunitat Valenciana · borrador de la convocatoria de 2027",
      fuentes: TIMES, fuenteTexto: "Times New Roman o Times 12",
      maxPaginas: 60, anexosIncluidos: true,
      interlineado: 1.5, minUnidades: 6, unidadTexto: "situaciones de aprendizaje",
      enlaces: "Solo se permiten en la webgrafía de la bibliografía", enlacesSoloFinal: true,
      portada: ["dni", "especialidad", "cuerpo"],
      penal: { tipo: "porFallo", valor: 0.16, max: 1, sobre: "la nota de la segunda prueba (criterios de 2025)" },
      invalidaUnidades: "Con menos de 6 situaciones de aprendizaje desarrolladas, la prueba se invalida.",
    },
    "cv2025": {
      nombre: "Comunitat Valenciana · convocatoria de 2025 (Orden 1/2025)",
      fuentes: ARIAL, fuenteTexto: "Arial 12",
      maxPaginas: 60, anexosIncluidos: false, maxAnexos: 15,
      interlineado: 1.5, minUnidades: 6, unidadTexto: "situaciones de aprendizaje",
      enlaces: "No se permiten", enlacesSoloFinal: false,
      portada: ["dni", "especialidad", "cuerpo"],
      penal: { tipo: "porFallo", valor: 0.16, max: 1, sobre: "la nota de la segunda prueba" },
      invalidaUnidades: "Con menos de 6 situaciones de aprendizaje desarrolladas, la prueba se invalida.",
    },
    "mad2025": {
      nombre: "Comunidad de Madrid · convocatoria de 2025",
      fuentes: ARIAL, fuenteTexto: "Arial 12",
      maxPaginas: 80, anexosIncluidos: true,
      interlineado: 2, margenPt: 72, nombreEnTodas: true,
      minUnidades: 12, unidadTexto: "unidades didácticas o situaciones de aprendizaje",
      enlaces: null,
      portada: ["especialidad"],
      penal: { tipo: "madrid", sobre: "la parte A (programación)" },
      invalidaUnidades: "Con menos de 12 unidades numeradas en el índice, la programación se califica con 0.",
    },
    "mur2025": {
      nombre: "Región de Murcia · convocatoria de 2025 (BORM 22/11/2024, anexo XIX)",
      fuentes: ARIAL, fuenteTexto: "Arial 11 sin comprimir (también en tablas, notas al pie y títulos)",
      maxPaginas: 70, anexosIncluidos: true, sinLimiteArchivo: true,
      interlineado: 1, tamMin: 11, tamEstricto: true,
      minUnidades: 12, unidadTexto: "unidades didácticas o de trabajo",
      enlaces: null,
      portada: ["dni", "especialidad", "cuerpo", "tribunal"],
      penal: { tipo: "murcia", sobre: "la programación" },
      invalidaUnidades: "La convocatoria exige definir al menos 12, numeradas y con título en el índice.",
    },
  };
  const A4 = { w: 595.28, h: 841.89 };

  function limpiaFuente(n) {
    return String(n || "").replace(/^[A-Z]{6}\+/, "").toLowerCase()
      .replace(/[-_,\s]?(bold|italic|oblique|regular|bolditalic|semibold|light|medium|black|psmt|mt|ps)+$/g, "")
      .replace(/[-_,\s]/g, "");
  }
  function esFuentePermitida(n, regla) {
    const f = limpiaFuente(n);
    if (!f) return true;
    if (/symbol|wingding|math|stix|zapf|webdings|emoji/.test(f)) return true; // símbolos y fórmulas
    return regla.fuentes.some(p => f.startsWith(p));
  }
  const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  function mediana(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function percentil(a, p) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; }
  const r1 = x => Math.round(x * 10) / 10;
  const coma = x => String(x).replace(".", ",");

  async function analizar(pdfjsLib, datos, opciones) {
    opciones = opciones || {};
    const regla = REGLAS[opciones.reglas || "cv2027"];
    const apellido = norm(opciones.apellido || "").trim();
    const tamBytes = datos.byteLength || datos.length;
    const pdf = await pdfjsLib.getDocument({ data: datos, isEvalSupported: false, disableFontFace: true }).promise;
    const n = pdf.numPages;

    const fuentesChars = new Map(), tamChars = new Map();
    let charsTotal = 0, charsComprimidos = 0, charsMenor10 = 0, charsMenor12 = 0, charsMenorMin = 0;
    const tamMin = regla.tamMin || 12;
    const paginasMenorMin = new Map();
    const ratiosInterlineado = [], izquierdas = [], derechas = [];
    const paginasNoA4 = [], enlaces = [], textosPagina = [];
    const paginasLetraPequena = new Map();

    for (let p = 1; p <= n; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const w = Math.min(vp.width, vp.height), h = Math.max(vp.width, vp.height);
      if (Math.abs(w - A4.w) > 6 || Math.abs(h - A4.h) > 6) paginasNoA4.push(p);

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
        const s = it.str || "";
        textoPag += s + (it.hasEOL ? "\n" : " ");
        const chars = s.replace(/\s/g, "").length;
        if (!chars) continue;
        const [a, b, c, d, x, y] = it.transform;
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
        if (tam < tamMin - 0.25) { charsMenorMin += chars; paginasMenorMin.set(p, (paginasMenorMin.get(p) || 0) + chars); }
        lineas.push({ y: Math.round(y * 2) / 2, tam, chars, x, xf: x + (it.width || 0) });
      }
      textosPagina.push(textoPag);

      // Interlineado y márgenes laterales sobre líneas de texto corrido
      const porY = new Map();
      for (const l of lineas) if (l.tam >= 9.5) {
        const prev = porY.get(l.y);
        porY.set(l.y, prev
          ? { y: l.y, tam: Math.max(prev.tam, l.tam), chars: prev.chars + l.chars, x: Math.min(prev.x, l.x), xf: Math.max(prev.xf, l.xf) }
          : { ...l });
      }
      const ys = [...porY.values()].filter(l => l.chars >= 25).sort((u, v) => v.y - u.y);
      for (let i = 1; i < ys.length; i++) {
        const gap = ys[i - 1].y - ys[i].y, tam = ys[i].tam;
        if (gap > 0 && gap < tam * 3) ratiosInterlineado.push(gap / tam);
      }
      for (const l of ys) { izquierdas.push(l.x); derechas.push(vp.width - l.xf); }

      const anots = await page.getAnnotations();
      for (const an of anots) if (an.subtype === "Link" && (an.url || an.unsafeUrl)) enlaces.push({ pagina: p, url: an.url || an.unsafeUrl });
    }

    // ---- Resultados ----
    const res = [];
    const add = (id, estado, titulo, detalle, penaliza) => res.push({ id, estado, titulo, detalle, penaliza: !!penaliza });

    const mb = tamBytes / 1048576;
    const sinLimite = regla.penal.tipo === "madrid" || regla.sinLimiteArchivo;
    add("tamano", mb <= 25 || sinLimite ? "ok" : "mal", "Tamaño del PDF", `${coma(r1(mb))} MB.` + (sinLimite ? "" : " Máximo 25 MB."), false);

    // Extensión
    const sinPortada = n - 1;
    let excesoPaginas = 0;
    if (regla.anexosIncluidos) {
      excesoPaginas = Math.max(0, sinPortada - regla.maxPaginas);
      add("paginas", excesoPaginas ? "mal" : "ok", "Extensión",
        `${n} páginas en total: ${sinPortada} sin contar la portada. Máximo ${regla.maxPaginas} con anexos incluidos.` +
        (excesoPaginas ? (regla.penal.tipo === "murcia" ? " Pasarse del máximo hace que la programación no se valore (0)." : ` Las ${excesoPaginas} páginas que sobran no se valorarían.`) : ""), regla.penal.tipo === "murcia" && excesoPaginas > 0);
    } else {
      add("paginas", sinPortada <= regla.maxPaginas + regla.maxAnexos ? "aviso" : "mal", "Extensión",
        `${n} páginas en total. Máximo ${regla.maxPaginas} sin contar portada, índice ni anexos, y los anexos no pueden pasar de ${regla.maxAnexos}. Compruébalo a mano: no podemos saber dónde empiezan los anexos.`, false);
    }

    add("a4", paginasNoA4.length ? "mal" : "ok", "Formato DIN-A4",
      paginasNoA4.length ? `Páginas que no son A4: ${paginasNoA4.slice(0, 15).join(", ")}${paginasNoA4.length > 15 ? "…" : ""}.` : "Todas las páginas son DIN-A4.", paginasNoA4.length > 0);

    // Tipo de letra
    const fuentes = [...fuentesChars.entries()].sort((a, b) => b[1] - a[1]);
    const malas = fuentes.filter(([f]) => !esFuentePermitida(f, regla));
    const charsMalas = malas.reduce((s, [, c]) => s + c, 0);
    const pctMalas = charsTotal ? charsMalas / charsTotal : 0;
    const nombreBonito = f => String(f).replace(/^[A-Z]{6}\+/, "");
    if (!charsTotal) {
      add("fuente", "aviso", "Tipo de letra", "No hemos podido leer texto en el PDF. ¿Es un documento escaneado? Exporta la programación a PDF desde Word o Google Docs.", false);
    } else {
      add("fuente", pctMalas > 0.02 ? "mal" : (malas.length ? "aviso" : "ok"), "Tipo de letra",
        `Exigida: ${regla.fuenteTexto}. ` + (malas.length
          ? `El ${Math.round(pctMalas * 100)} % del texto usa otra letra: ${malas.slice(0, 4).map(([f]) => nombreBonito(f)).join(", ")}.`
          : `Todo el texto usa la letra correcta (${fuentes.slice(0, 2).map(([f]) => nombreBonito(f)).join(", ")}).`), pctMalas > 0.02);
    }

    // Tamaño de letra
    if (charsTotal && regla.tamEstricto) {
      const pct = charsMenorMin / charsTotal;
      const tamPrincipal = [...tamChars.entries()].sort((a, b) => b[1] - a[1])[0];
      const pags = [...paginasMenorMin.entries()].filter(([, c]) => c > 20).map(([p]) => p);
      const estado = pct > 0.005 ? "mal" : (charsMenorMin ? "aviso" : "ok");
      add("tamletra", estado, "Tamaño de letra",
        `Tamaño más usado: ${coma(tamPrincipal ? tamPrincipal[0] : "?")} pt. Mínimo exigido: ${tamMin} pt en todo el documento, incluidas tablas, notas al pie y números de página.` +
        (estado === "mal" ? ` Hay texto por debajo de ${tamMin} pt${pags.length ? " en las páginas " + pags.slice(0, 12).join(", ") : ""}.` : estado === "aviso" ? " Hay algún carácter suelto más pequeño (puede ser un símbolo o un superíndice); revísalo." : " Todo el texto cumple."),
        estado === "mal");
    } else if (charsTotal) {
      const pctMenor12 = charsMenor12 / charsTotal, pctMenor10 = charsMenor10 / charsTotal;
      const tamPrincipal = [...tamChars.entries()].sort((a, b) => b[1] - a[1])[0];
      const pagsPeq = [...paginasLetraPequena.entries()].filter(([, c]) => c > 40).map(([p]) => p);
      let estado = "ok", det = `Tamaño más usado: ${coma(tamPrincipal ? tamPrincipal[0] : "?")} pt.`;
      if (pctMenor12 > 0.5) { estado = "mal"; det += ` El ${Math.round(pctMenor12 * 100)} % del texto está por debajo de 12 pt: el cuerpo del texto debe ir a 12.`; }
      else if (pctMenor10 > 0.01) { estado = "mal"; det += ` Hay texto por debajo de 10 pt en las páginas ${pagsPeq.slice(0, 12).join(", ")}.`; }
      else if (pctMenor12 > 0.15) { estado = "aviso"; det += ` El ${Math.round(pctMenor12 * 100)} % del texto está por debajo de 12 pt. Solo se admite en tablas y gráficos.`; }
      else det += " El cuerpo del texto cumple los 12 pt.";
      add("tamletra", estado, "Tamaño de letra", det, estado === "mal");
    }

    // Letra comprimida
    const pctComp = charsTotal ? charsComprimidos / charsTotal : 0;
    add("comprimida", pctComp > 0.02 ? "mal" : "ok", "Letra comprimida",
      pctComp > 0.02 ? `El ${Math.round(pctComp * 100)} % del texto tiene la letra estrechada horizontalmente.` : "No se detecta letra comprimida.", pctComp > 0.02);

    // Interlineado (1 línea sencilla ≈ 1,15 × tamaño de letra)
    if (ratiosInterlineado.length > 20) {
      const med = mediana(ratiosInterlineado) / 1.15;
      const objetivo = regla.interlineado, txtObj = objetivo === 2 ? "doble" : objetivo === 1 ? "sencillo" : "1,5";
      const umbral = objetivo === 2 ? 1.75 : objetivo === 1 ? 0.9 : 1.2;
      const pctBajo = ratiosInterlineado.filter(r => r / 1.15 < umbral).length / ratiosInterlineado.length;
      let estado = "ok", det = `Interlineado medio estimado: ${coma(r1(med))} (exigido: ${txtObj}).`;
      if (med < umbral) { estado = "mal"; det += ` El cuerpo del texto parece tener un interlineado menor que ${txtObj}.`; }
      else if (pctBajo > 0.35) { estado = "aviso"; det += ` Alrededor del ${Math.round(pctBajo * 100)} % de las líneas tienen menos interlineado. Solo se permite en tablas.`; }
      add("interlineado", estado, "Interlineado", det + " Es una estimación.", estado === "mal");
    } else {
      add("interlineado", "aviso", "Interlineado", "No hay suficiente texto corrido para estimarlo.", false);
    }

    // Márgenes laterales (solo si la convocatoria los fija)
    if (regla.margenPt && izquierdas.length > 20) {
      const izq = percentil(izquierdas, 0.05), der = percentil(derechas, 0.05);
      const tol = 5, cm = v => coma(r1(v / 28.35));
      const mal = izq < regla.margenPt - tol || der < regla.margenPt - tol - 20; // el texto justificado no siempre llega al borde derecho
      add("margenes", mal ? "mal" : "ok", "Márgenes",
        `Margen izquierdo estimado: ${cm(izq)} cm; el texto llega hasta ${cm(der)} cm del borde derecho. Exigidos: 2,54 cm por cada lado.` +
        (mal ? " Parece que los márgenes son más estrechos." : ""), mal);
    }

    // Enlaces
    if (regla.enlaces) {
      if (enlaces.length) {
        const pags = [...new Set(enlaces.map(e => e.pagina))];
        const soloFinal = regla.enlacesSoloFinal && pags.every(p => p >= n - 3);
        add("enlaces", soloFinal ? "aviso" : "mal", "Hipervínculos",
          `${enlaces.length} enlace(s) en las páginas ${pags.slice(0, 12).join(", ")}. ${regla.enlaces}.` + (soloFinal ? " Parecen estar en la bibliografía; compruébalo." : ""), !soloFinal);
      } else add("enlaces", "ok", "Hipervínculos", "No hay enlaces activos.", false);
    }

    // Portada
    const portada = (textosPagina[0] || "").replace(/\s+/g, " ");
    const comprueba = {
      dni: () => /\b[XYZ]?\d{7,8}[\s-]?[A-HJ-NP-TV-Z]\b/i.test(portada) || /\bDNI\b|\bNIE\b/i.test(portada),
      especialidad: () => /especialidad|especialitat/i.test(portada),
      cuerpo: () => /cuerpo|\bcos\b|enseñanza secundaria|ensenyament secundari|profesor|professor/i.test(portada),
      tribunal: () => /tribunal/i.test(portada),
    };
    const faltan = regla.portada.filter(k => !comprueba[k]());
    if (regla.nombreEnTodas && apellido && !norm(portada).includes(apellido)) faltan.push("tu apellido");
    add("portada", faltan.length ? "aviso" : "ok", "Portada",
      (faltan.length ? `No encontramos en la primera página: ${faltan.join(", ")}. ` : "La portada parece completa. ") +
      (regla.nombreEnTodas ? "Debe identificarte, indicar la especialidad e ir firmada (la firma compruébala tú)."
        : regla.portada.includes("tribunal") ? "Debe llevar nombre, apellidos, DNI, cuerpo, especialidad, número de tribunal y la materia, etapa y nivel (o ciclo y módulo en FP)."
        : "Debe llevar DNI, nombre y apellidos, cuerpo y especialidad."),
      faltan.length > 0 && regla.penal.tipo !== "murcia");

    // Nombre en todas las hojas (Madrid)
    if (regla.nombreEnTodas) {
      if (apellido) {
        const sin = textosPagina.map((t, i) => norm(t).includes(apellido) ? null : i + 1).filter(Boolean);
        add("nombre", sin.length ? "mal" : "ok", "Nombre y apellidos en todas las hojas",
          sin.length ? `Tu apellido no aparece en ${sin.length} página(s): ${sin.slice(0, 15).join(", ")}${sin.length > 15 ? "…" : ""}. Ponlo en el encabezado o en el pie.` : "Tu apellido aparece en todas las páginas.", sin.length > 0);
      } else {
        add("nombre", "aviso", "Nombre y apellidos en todas las hojas", "Escribe tu primer apellido arriba para comprobar que aparece en todas las páginas, por ejemplo en el encabezado.", false);
      }
    }

    // Unidades numeradas
    const todo = textosPagina.join("\n");
    const nums = new Set();
    const re = /(?:situaci[oó]n(?:es)?\s+de\s+aprendizaje|situaci[oó]\s+d[’'`]?\s*aprenentatge|unidad(?:es)?\s+did[aá]ctica?s?|unidad(?:es)?\s+de\s+(?:trabajo|programaci[oó]n)|\bS\.?A\.?|\bU\.?D\.?|\bU\.?T\.?|\bU\.?P\.?)\s*(?:n[º°o]\.?\s*)?(\d{1,2})\b/gi;
    let m; while ((m = re.exec(todo))) { const k = +m[1]; if (k >= 1 && k <= 30) nums.add(k); }
    let consecutivas = 0; while (nums.has(consecutivas + 1)) consecutivas++;
    const min = regla.minUnidades;
    add("unidades", consecutivas >= min ? "ok" : (consecutivas ? "mal" : "aviso"), `Mínimo de ${min} ${regla.unidadTexto}`,
      consecutivas >= min ? `Encontramos numeradas de la 1 a la ${consecutivas}. Recuerda que deben estar desarrolladas, no solo enumeradas.`
        : consecutivas ? `Solo encontramos numeradas de la 1 a la ${consecutivas}. ${regla.invalidaUnidades}`
          : `No hemos podido identificar las unidades numeradas (por ejemplo "UD 1", "SA 1" o "Situación de aprendizaje 1"). Compruébalo: ${regla.invalidaUnidades.charAt(0).toLowerCase() + regla.invalidaUnidades.slice(1)}`, false);

    // Penalización estimada
    const fallosFormato = res.filter(r => r.penaliza).length;
    let penalizacionEstimada = 0, penalizacionTexto = "";
    if (regla.penal.tipo === "porFallo") {
      penalizacionEstimada = Math.min(regla.penal.max, Math.round(fallosFormato * regla.penal.valor * 100) / 100);
      penalizacionTexto = penalizacionEstimada ? `−${coma(penalizacionEstimada)}` : "0";
    } else if (regla.penal.tipo === "murcia") {
      penalizacionEstimada = fallosFormato ? 10 : 0;
      penalizacionTexto = fallosFormato ? "0 / 10|la programación no se valoraría y contaría con un 0 en todos sus indicadores; además, la unidad didáctica tendría que salir del temario oficial" : "0";
    } else {
      const partes = [];
      if (consecutivas && consecutivas < min) partes.push("un 0 en la parte A por no llegar a 12 unidades");
      if (fallosFormato) partes.push("hasta −5 puntos por formato");
      if (excesoPaginas) partes.push("−2 puntos por pasar de 80 páginas");
      penalizacionEstimada = (consecutivas && consecutivas < min) ? 10 : Math.min(10, (fallosFormato ? 5 : 0) + (excesoPaginas ? 2 : 0));
      penalizacionTexto = partes.length ? (consecutivas && consecutivas < min ? "0 / 10" : `hasta −${penalizacionEstimada}`) : "0";
      if (partes.length) penalizacionTexto += "|" + partes.join("; ");
    }
    return { reglas: regla.nombre, sobre: regla.penal.sobre, tipoPenal: regla.penal.tipo, paginas: n, resultados: res,
      penalizacionEstimada, penalizacionTexto, fallosFormato,
      fuentes: fuentes.slice(0, 6).map(([f, c]) => ({ fuente: nombreBonito(f), caracteres: c })) };
  }

  const api = { analizar, REGLAS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Comprobador = api;
})(typeof window !== "undefined" ? window : globalThis);
