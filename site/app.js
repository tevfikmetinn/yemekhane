// Statik veri okur, menüyü render eder. Sunucu yok.
const DATA_BASE = "../data";     // GitHub Pages root için "./data" yapılacak (deploy adımı)
const IMG_BASE = "../images";

async function loadJSON(path) {
  const resp = await fetch(path, { cache: "no-store" });
  if (!resp.ok) throw new Error(`${path}: ${resp.status}`);
  return resp.json();
}

function fmt(n) {
  // Okulun yazdığı gibi: 17.6 -> "17.6", 237 -> "237" (yuvarlama yok, sadece toplama hatası temizlenir)
  if (n == null || isNaN(n)) return "–";
  return String(Math.round(n * 10) / 10);
}

function trDate(iso) {
  if (!iso) return "–";
  const d = new Date(iso);
  return d.toLocaleString("tr-TR", { dateStyle: "long", timeStyle: "short" });
}

function trTime(iso) {
  if (!iso) return "–";
  const d = new Date(iso);
  return d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
}

function renderComponent(c, food) {
  const div = document.createElement("article");
  div.className = "component" + (food ? "" : " unknown");

  const thumb = document.createElement("div");
  thumb.className = "thumb";
  if (food && food.image) {
    const img = document.createElement("img");
    img.src = `${IMG_BASE}/${food.image.replace(/^images\//, "")}`;
    img.alt = food.name;
    img.onerror = () => { thumb.textContent = "🍽"; thumb.querySelector("img")?.remove(); };
    thumb.appendChild(img);
  } else {
    thumb.textContent = "🍽";
  }

  const body = document.createElement("div");
  body.className = "body";
  const h3 = document.createElement("h3");
  h3.textContent = c.raw;
  if (!food) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "görseli yok";
    h3.appendChild(badge);
  }
  body.appendChild(h3);

  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = c.role || "";
  body.appendChild(meta);

  const nut = document.createElement("div");
  nut.className = "nut";
  const n = c.nutrition;
  if (n) {
    const macros = [["P", n.protein_g], ["K", n.carb_g], ["Y", n.fat_g]]
      .filter(([, v]) => v != null)
      .map(([k, v]) => `${k} ${fmt(v)}`)
      .join(" · ");
    nut.innerHTML = `<span class="big">${fmt(n.kcal)} kcal</span> ${macros}`;
  } else {
    nut.textContent = "–";
  }

  div.append(thumb, body, nut);
  return div;
}

async function loadFoodIndex(currentData) {
  // Sadece şu an menüde olan food_id'leri yükle (gereksiz request olmasın)
  const ids = [...new Set(currentData.components.map(c => c.food_id).filter(Boolean))];
  const map = {};
  await Promise.all(ids.map(async (id) => {
    try {
      map[id] = await loadJSON(`${DATA_BASE}/foods/${id}.json`);
    } catch (e) {
      console.warn("food yüklenemedi:", id, e);
    }
  }));
  return map;
}

function computeTotals(components) {
  const t = { kcal: 0, protein_g: 0, carb_g: 0, fat_g: 0 };
  let counted = 0;
  for (const c of components) {
    const n = c.nutrition;
    if (!n) continue;
    t.kcal += +n.kcal || 0;
    t.protein_g += +n.protein_g || 0;
    t.carb_g += +n.carb_g || 0;
    t.fat_g += +n.fat_g || 0;
    counted++;
  }
  return { ...t, counted };
}

function todayISO_TR() {
  // Her zaman Türkiye saati (UTC+3, DST yok) - tarayıcı saat dilimine bağımsız
  const trMs = Date.now() + 3 * 3600 * 1000;
  return new Date(trMs).toISOString().slice(0, 10);
}

function dayContext(menuDate) {
  // Bugün vs menü tarihi farkı + hafta sonu kontrolü
  const todayStr = todayISO_TR();
  // UTC parse - getDay() yerel timezone kullanmaması için
  const [y, m, d] = todayStr.split("-").map(Number);
  const today = new Date(Date.UTC(y, m - 1, d));
  const dow = today.getUTCDay(); // 0=Pzr, 6=Cmt
  const isWeekend = dow === 0 || dow === 6;
  const isStale = menuDate && menuDate !== todayStr;
  return { todayStr, isWeekend, isStale, dow };
}

async function main() {
  const root = document.getElementById("menu-root");
  const status = document.getElementById("status-line");
  const totalsBox = document.getElementById("totals");
  const updatedAt = document.getElementById("updated-at");

  let current;
  try {
    current = await loadJSON(`${DATA_BASE}/current.json`);
  } catch (e) {
    root.innerHTML = `<div class="empty">Henüz menü verisi yok.<br><small>Hafta içi 09:00 sonrası tekrar bak.</small></div>`;
    status.textContent = "Veri bulunamadı";
    return;
  }

  const ctx = dayContext(current.date);

  status.textContent = current.site_date || current.date || "—";

  // Menü yayın bilgisi: "Menü yayınlandı: 09:23 · Son kontrol: 14:45"
  const publishedLine = document.getElementById("published-line");
  if (publishedLine) {
    const pub = current.menu_published_at;
    const check = current.fetched_at;
    if (pub) {
      const sameDay = pub.slice(0, 10) === (check || "").slice(0, 10);
      publishedLine.innerHTML = sameDay
        ? `Menü yayınlandı: <strong>${trTime(pub)}</strong> · Son kontrol: ${trTime(check)}`
        : `Menü tarihi: <strong>${trDate(pub)}</strong> · Son kontrol: ${trDate(check)}`;
    } else if (check) {
      publishedLine.innerHTML = `Son güncelleme: <strong>${trDate(check)}</strong>`;
    }
  }
  if (updatedAt) updatedAt.textContent = trDate(current.fetched_at); // legacy fallback

  // Veri yok / boş durum
  if (!current.components || current.components.length === 0) {
    if (ctx.isWeekend) {
      root.innerHTML = `<div class="empty">📅 Hafta sonu, yemekhane kapalı.<br><small>Pazartesi sabahı yeni menü gelir.</small></div>`;
    } else {
      root.innerHTML = `<div class="empty">Bugün için menü henüz yayınlanmadı.<br><small>Genelde 09:00 civarı yayınlanır, biraz sonra tekrar bak.</small></div>`;
    }
    return;
  }

  // Veri var ama tarih bugünle eşleşmiyor (eski menü) — banner AYRI slot'a
  const bannerSlot = document.getElementById("banner-slot");
  if (ctx.isStale && bannerSlot) {
    let msg;
    if (ctx.isWeekend) {
      msg = `📅 Hafta sonu — yemekhane kapalı.<br><small>Aşağıda son hafta içi menüsü görünüyor (<strong>${current.site_date || current.date}</strong>). Pazartesi sabahı yeni menü gelir.</small>`;
    } else {
      msg = `⏳ Bugünün menüsü henüz yayınlanmadı.<br><small>Aşağıda son güncel menü (<strong>${current.site_date || current.date}</strong>). Genelde 09:00 civarı güncellenir.</small>`;
    }
    bannerSlot.innerHTML = `<div class="stale-banner">${msg}</div>`;
  } else if (bannerSlot) {
    bannerSlot.innerHTML = "";
  }

  const foods = await loadFoodIndex(current);
  root.innerHTML = "";
  for (const c of current.components) {
    // Eşleşme sadece fotoğraf içindir: emin değilsek gösterme
    const food = c.food_id && !c.needs_review ? foods[c.food_id] : null;
    root.appendChild(renderComponent(c, food));
  }

  const totals = computeTotals(current.components);
  if (totals.counted > 0) {
    document.getElementById("t-kcal").textContent = fmt(totals.kcal);
    document.getElementById("t-protein").textContent = fmt(totals.protein_g);
    document.getElementById("t-carb").textContent = fmt(totals.carb_g);
    document.getElementById("t-fat").textContent = fmt(totals.fat_g);
    totalsBox.hidden = false;
    renderMacroDonut(totals);
  }
}

function renderMacroDonut(totals) {
  // Kalori bazlı yüzde: karb 4 kcal/g, protein 4 kcal/g, yağ 9 kcal/g
  const carbKcal    = (+totals.carb_g    || 0) * 4;
  const proteinKcal = (+totals.protein_g || 0) * 4;
  const fatKcal     = (+totals.fat_g     || 0) * 9;
  const macroSum = carbKcal + proteinKcal + fatKcal;
  if (macroSum <= 0) return;

  const carbPct    = (carbKcal    / macroSum) * 100;
  const proteinPct = (proteinKcal / macroSum) * 100;
  const fatPct     = 100 - carbPct - proteinPct;

  const donut = document.getElementById("macro-donut");
  if (donut) {
    donut.style.setProperty("--carb-end", `${carbPct}%`);
    donut.style.setProperty("--protein-end", `${carbPct + proteinPct}%`);
  }

  const macroKcal = document.getElementById("macro-kcal");
  if (macroKcal) macroKcal.textContent = fmt(totals.kcal);

  const r = (n) => `%${Math.round(n)}`;
  const g = (n) => `${fmt(+n || 0)} g`;

  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  set("legend-carb-pct",    r(carbPct));
  set("legend-carb-g",      g(totals.carb_g));
  set("legend-protein-pct", r(proteinPct));
  set("legend-protein-g",   g(totals.protein_g));
  set("legend-fat-pct",     r(fatPct));
  set("legend-fat-g",       g(totals.fat_g));

  // Interaktif detay paneli — hover/tap ile değişen bilgilendirme
  setupMacroDetail({
    carb:    { pct: carbPct,    g: +totals.carb_g    || 0, kcal: carbKcal    },
    protein: { pct: proteinPct, g: +totals.protein_g || 0, kcal: proteinKcal },
    fat:     { pct: fatPct,     g: +totals.fat_g     || 0, kcal: fatKcal     },
  });
}

function setupMacroDetail(data) {
  const META = {
    carb:    { name: "Karbonhidrat" },
    protein: { name: "Protein"      },
    fat:     { name: "Yağ"          },
  };

  const detail = document.getElementById("macro-detail");
  if (!detail) return;

  function render(key) {
    const meta = META[key];
    const v = data[key];
    if (!meta || !v) return;

    detail.dataset.active = key;
    document.getElementById("md-name").textContent = meta.name;
    document.getElementById("md-pct").textContent = `%${Math.round(v.pct)}`;
    document.getElementById("md-g").textContent = `${fmt(v.g)} g`;
    document.getElementById("md-kcal").textContent = `${Math.round(v.kcal)} kcal`;
  }

  // Default: en büyük dilim
  const biggest = Object.entries(data).reduce((a, b) => b[1].pct > a[1].pct ? b : a)[0];
  render(biggest);

  // Legend row hover + tap
  const keys = ["carb", "protein", "fat"];
  document.querySelectorAll(".macro-row").forEach((row, i) => {
    const key = keys[i];
    row.addEventListener("mouseenter", () => render(key));
    row.addEventListener("click", () => render(key));
  });

  // Donut tıklama — mouse pozisyonu ile dilim algılama
  const donut = document.getElementById("macro-donut");
  if (donut) {
    const handleDonut = (e) => {
      const rect = donut.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const px = (e.clientX ?? e.touches?.[0]?.clientX) - rect.left - cx;
      const py = (e.clientY ?? e.touches?.[0]?.clientY) - rect.top - cy;

      // atan2: -π..π, 0 sağ yatay. Conic 'from -90deg' (saat 9) saat yönü.
      // Saat 9'dan saat yönü → 0°=sol, 90°=alt, 180°=sağ, 270°=üst.
      let angle = Math.atan2(py, px) * 180 / Math.PI; // -180..180, 0 sağ
      angle = (angle + 180) % 360; // 0 = sol, saat yönünde

      const carbEnd = data.carb.pct * 3.6;
      const proteinEnd = carbEnd + data.protein.pct * 3.6;

      let key;
      if (angle < carbEnd) key = "carb";
      else if (angle < proteinEnd) key = "protein";
      else key = "fat";
      render(key);
    };
    donut.addEventListener("click", handleDonut);
    donut.addEventListener("mousemove", handleDonut);
  }
}

main().catch(err => {
  console.error(err);
  document.getElementById("menu-root").innerHTML =
    `<div class="empty">Bir şeyler ters gitti: ${err.message}</div>`;
});

