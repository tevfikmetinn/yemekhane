"""Fırat Üni. Üniversite Evi ana sayfasından günlük menüyü çeker.

Strateji (site Kasım 2026'da haftalık menü tasarımına geçti):
  1. https://unievi.firat.edu.tr/ HTML'i indirilir.
  2. `<!--Üniversite Yemekhanesi Başlangıç-->` sonrasındaki her
     `<section class="fm-panel">` bir gündür: tarih + yemekler + besin değeri.
  3. Bugüne kadarki günler `data/menus/YYYY-MM-DD.json` olarak arşivlenir
     (kaçırılan gün varsa hafta içinde kendiliğinden tamamlanır).
     Bugünün menüsü ayrıca `data/current.json`'a yazılır.
  4. Yemek isimleri, fotoğraf bulmak için fuzzy matcher'a verilir. Besin
     değerleri okulun sitesinden gelir, bizim tahminimiz değildir.
  5. Bugün için menü yoksa (tatil, hafta sonu) current.json'a dokunulmaz.
     Menü bölümü var ama tanınmıyorsa hiçbir şey yazılmaz, hata verilir.

Çalıştırma:
  python scraper/scrape.py            # production: gerçek URL'den çeker
  python scraper/scrape.py --html X   # X dosyasını lokal olarak parse eder
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

from bs4 import BeautifulSoup

from matcher import FoodMatcher
from normalize import clean_display

URL = "https://unievi.firat.edu.tr/"
USER_AGENT = "yemekhane-scraper/0.1 (+github)"
ROOT = Path(__file__).resolve().parent.parent
FOODS_DIR = ROOT / "data" / "foods"
MENUS_DIR = ROOT / "data" / "menus"
CURRENT_FILE = ROOT / "data" / "current.json"
UNKNOWN_LOG = ROOT / "data" / "unknown_items.json"
TZ_TR = timezone(timedelta(hours=3))


def fetch_html(url: str = URL) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read().decode("utf-8", errors="replace")


def extract_menu_region(html: str) -> str | None:
    """`<!--Üniversite Yemekhanesi Başlangıç-->` ile başlayan bölgeyi al.

    Bitiş için kapanış yorumu güvenilir değil, sonraki bölüm başlangıcına
    kadar kes. Sırasıyla: Birimden haberler / Ana sayfa son / İçerik Başlangıç.
    """
    start_pat = re.compile(r"<!--\s*Üniversite Yemekhanesi Başlangıç\s*-->", re.IGNORECASE)
    start = start_pat.search(html)
    if not start:
        return None

    # Bitiş adayları (hangisi daha önce gelirse onu al)
    end_candidates = [
        r"<!--\s*Üniversite Yemekhanesi\s*son",
        r"<!--\s*Ana sayfa son",
        r"<!--+\s*İçerik Başlangıç",
        r"<!---?Birimden haberler",
    ]
    rest = html[start.end():]
    cut = len(rest)
    for pat in end_candidates:
        m = re.search(pat, rest, re.IGNORECASE)
        if m and m.start() < cut:
            cut = m.start()
    region = rest[:cut].strip()
    return region or None


MONTHS = {
    "ocak": 1, "şubat": 2, "mart": 3, "nisan": 4, "mayıs": 5, "haziran": 6,
    "temmuz": 7, "ağustos": 8, "eylül": 9, "ekim": 10, "kasım": 11, "aralık": 12,
}
_DATE_RE = re.compile(r"(\d{1,2})\s+([^\W\d_]+)\s+(\d{4})")
_NUM_RE = re.compile(r"\d+(?:[.,]\d+)?")
NUTRIENTS = {"protein": "protein_g", "karbonhidrat": "carb_g", "yağ": "fat_g"}


def _number(text: str) -> float | None:
    m = _NUM_RE.search(text)
    return float(m.group().replace(",", ".")) if m else None


def _parse_date(text: str) -> str | None:
    """'24 Aralık 2026 Bugün' -> '2026-12-24'"""
    m = _DATE_RE.search(text)
    month = MONTHS.get(m.group(2).lower()) if m else None
    if not month:
        return None
    return f"{int(m.group(3)):04d}-{month:02d}-{int(m.group(1)):02d}"


def _parse_dish(dish) -> dict | None:
    name = dish.select_one(".fm-details strong")
    raw = clean_display(name.get_text(" ", strip=True)) if name else ""
    if not raw:
        return None
    nutrition = {}
    energy = dish.select_one(".fm-energy")
    if energy:
        nutrition["kcal"] = _number(energy.get_text(" ", strip=True))
    for span in dish.select(".fm-nut span"):
        text = span.get_text(" ", strip=True)
        key = NUTRIENTS.get(text.split(" ")[0].lower()) if text else None
        if key:
            nutrition[key] = _number(text)
    nutrition = {k: v for k, v in nutrition.items() if v is not None}
    role = dish.select_one(".fm-details small")
    return {
        "raw": raw,
        "role": clean_display(role.get_text(" ", strip=True)) if role else None,
        "nutrition": nutrition or None,
    }


def extract_days(region_html: str) -> dict[str, dict] | None:
    """{"2026-12-24": {"site_date": ..., "dishes": [...]}}

    Menü ilan edilmemiş günler atlanır. Hiç tarihli panel yoksa None döner:
    site tasarımı değişmiş demektir.
    """
    soup = BeautifulSoup(region_html, "html.parser")
    days: dict[str, dict] = {}
    recognized = False
    for panel in soup.select(".fm-panel"):
        date_el = panel.select_one(".fm-heading small")
        date = _parse_date(date_el.get_text(" ", strip=True)) if date_el else None
        if not date:
            continue
        recognized = True
        dishes = [d for d in map(_parse_dish, panel.select(".fm-dish")) if d]
        if dishes:
            title = panel.select_one(".fm-heading h3")
            weekday = title.get_text(" ", strip=True).split(" ")[0] if title else ""
            day_text = _DATE_RE.search(date_el.get_text(" ", strip=True)).group()
            days[date] = {"site_date": f"{day_text} {weekday}".strip(), "dishes": dishes}
        elif panel.select_one(".fm-dish"):
            return None  # yemek kutusu var ama isim okunamıyor
    return days if recognized else None


def today_iso() -> str:
    return datetime.now(TZ_TR).strftime("%Y-%m-%d")


def build_menu(date: str, day: dict, matcher: FoodMatcher, now: str) -> dict:
    components = []
    unknowns = []
    for dish in day["dishes"]:
        m = matcher.match(dish["raw"])
        comp = {"raw": dish["raw"], "role": dish["role"], "food_id": m.get("food_id")}
        if m["status"] == "matched":
            comp.update(score=m["score"], auto=True)
        elif m["status"] == "suggest":
            comp.update(score=m["score"], auto=False, needs_review=True)
        else:
            comp["needs_review"] = True
            unknowns.append(dish["raw"])
        if dish["nutrition"]:
            comp["nutrition"] = dish["nutrition"]
        components.append(comp)
    return {
        "status": "ok",
        "date": date,
        "site_date": day["site_date"],
        "nutrition_source": "official",
        "fetched_at": now,
        "components": components,
        "unknown_count": len(unknowns),
        "unknowns": unknowns,
    }


def scrape(html: str | None = None) -> dict:
    """{"status", "today", "menus"}; menus bugüne kadarki günleri içerir."""
    if html is None:
        html = fetch_html()
    today = today_iso()
    region = extract_menu_region(html)
    if region is None:
        return {"status": "no-slot", "today": today, "menus": []}
    days = extract_days(region)
    if days is None:
        return {"status": "layout-changed", "today": today, "menus": []}

    matcher = FoodMatcher(FOODS_DIR)
    now = datetime.now(TZ_TR).isoformat()
    menus = [build_menu(d, days[d], matcher, now) for d in sorted(days) if d <= today]
    return {"status": "ok" if today in days else "no-menu-today", "today": today, "menus": menus}


def _signature(menu: dict) -> tuple:
    """Zaman damgaları hariç içerik: aynıysa dosya yazılmaz, boşa commit/deploy olmaz."""
    return (
        menu.get("date"),
        json.dumps(menu.get("components", []), ensure_ascii=False, sort_keys=True),
    )


def write_if_changed(path: Path, menu: dict) -> bool:
    if path.exists():
        try:
            if _signature(json.loads(path.read_text(encoding="utf-8"))) == _signature(menu):
                return False
        except (json.JSONDecodeError, OSError):
            pass
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(menu, ensure_ascii=False, indent=2), encoding="utf-8")
    return True


def save(result: dict) -> None:
    # Bileşen index'i her durumda güncel kalsın (admin paneli kullanır)
    rebuild_foods_index()

    for menu in result["menus"]:
        menu["menu_published_at"] = menu["fetched_at"]
        changed = write_if_changed(MENUS_DIR / f"{menu['date']}.json", menu)
        if menu["date"] == result["today"]:
            write_if_changed(CURRENT_FILE, menu)
        if changed:
            print(f"[scrape] yazıldı: {menu['date']}, {len(menu['components'])} yemek, "
                  f"{menu['unknown_count']} bilinmeyen")
            log_unknowns(menu)
    print(f"[scrape] status={result['status']}, {len(result['menus'])} gün kontrol edildi")


def log_unknowns(menu: dict) -> None:
    if not menu["unknowns"]:
        return
    existing = []
    if UNKNOWN_LOG.exists():
        try:
            existing = json.loads(UNKNOWN_LOG.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    existing.append({"date": menu["date"], "items": menu["unknowns"]})
    UNKNOWN_LOG.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")


def rebuild_foods_index() -> None:
    """data/foods/_index.json'ı tüm bileşen meta'larıyla yeniden üret.
    Admin paneli arama/listeleme için bu manifest'i okur."""
    entries = []
    for path in sorted(FOODS_DIR.glob("*.json")):
        if path.name.startswith("_"):
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            continue
        entries.append({
            "id": data.get("id", path.stem),
            "name": data.get("name", ""),
            "category": data.get("category", ""),
            "is_generic": bool(data.get("is_generic", False)),
        })
    (FOODS_DIR / "_index.json").write_text(
        json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--html", help="URL yerine yerel HTML dosyası kullan")
    args = ap.parse_args()

    if args.html:
        html = Path(args.html).read_text(encoding="utf-8", errors="replace")
    else:
        html = None

    result = scrape(html)
    save(result)
    if result["status"] == "layout-changed":
        print("::error::Menü bölümü tanınmadı, site tasarımı değişmiş olabilir. "
              "scraper/scrape.py içindeki extract_days güncellenmeli.")
        # Hatalı run GitHub'dan mail attırır; 15 dk'da bir değil sadece 09:xx'te uyar
        return 1 if datetime.now(TZ_TR).hour == 9 else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
