const express = require("express");
const { chromium } = require("playwright");

const app = express();
const PORT = process.env.PORT || 10000;

const MANIFEST = {
    id: "org.cinesrc.autoplay",
    version: "3.1.0",
    name: "CineSrc Auto-Play",
    description: "Lecture automatique via cinesrc.st sans choix de source",
    resources: ["stream"],
    types: ["movie", "series"],
    idPrefixes: ["tt", "tmdb"],
    catalogs: []
};

const tmdbCache = new Map();
const urlCache = new Map();
const failCache = new Map();
const CACHE_MS = 10 * 60 * 1000;
const FAIL_MS = 60 * 1000;

let browserP = null;
function getBrowser() {
    if (!browserP) {
        browserP = chromium.launch({
            headless: true,
            args: [
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage",
                "--disable-gpu",
                "--disable-blink-features=AutomationControlled",
                "--disable-web-security",
                "--disable-features=IsolateOrigins,site-per-process"
            ]
        }).catch(e => { browserP = null; console.error("[browser] launch failed:", e.message); throw e; });
    }
    return browserP;
}

// Pré-lancement au boot
getBrowser().then(() => console.log("[browser] Chromium ready")).catch(() => {});

let queue = Promise.resolve();
function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
}

async function toTmdbId(type, baseId) {
    if (!baseId.startsWith("tt")) return baseId;
    if (tmdbCache.has(baseId)) return tmdbCache.get(baseId);
    try {
        const r = await fetch(`https://v3-cinemeta.strem.io/meta/${type}/${baseId}.json`);
        const meta = (await r.json()).meta || {};
        const id = meta.moviedb_id || meta.tmdb_id;
        if (id) tmdbCache.set(baseId, String(id));
        return id ? String(id) : null;
    } catch { return null; }
}

async function resolveViaBrowser(embedUrl) {
    const browser = await getBrowser();
    const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        bypassCSP: true
    });
    await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
        delete navigator.__proto__.webdriver;
    });
    const page = await context.newPage();
    let found = null;
    page.on("response", resp => {
        if (found) return;
        const u = resp.url();
        const ct = (resp.headers() || {})["content-type"] || "";
        if (u.includes(".m3u8") || ct.includes("mpegurl") || u.includes(".mp4")) {
            found = u;
            console.log("[resolve] FOUND:", u);
        }
    });
    try {
        await page.goto(embedUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
        for (let i = 0; i < 25 && !found; i++) await page.waitForTimeout(1000);
    } finally {
        await context.close().catch(() => {});
    }
    return found;
}

async function resolveStream(embedUrl, key) {
    const hit = urlCache.get(key);
    if (hit && Date.now() - hit.ts < CACHE_MS) {
        console.log("[cache] HIT", key);
        return hit.url;
    }
    const fail = failCache.get(key);
    if (fail && Date.now() - fail < FAIL_MS) return null;
    const url = await enqueue(() => resolveViaBrowser(embedUrl));
    if (url) urlCache.set(key, { url, ts: Date.now() });
    else failCache.set(key, Date.now());
    return url;
}

app.get("/manifest.json", (req, res) => res.json(MANIFEST));
app.get("/health", (req, res) => res.json({
    ok: true, cache: urlCache.size, fail: failCache.size, ts: new Date().toISOString()
}));

app.get("/stream/:type/:id.json", async (req, res) => {
    const t0 = Date.now();
    try {
        const { type, id } = req.params;
        let parts = id.split(":");
        if (parts[0] === "tmdb") parts = parts.slice(1);
        const baseId = parts[0];
        let embedUrl, key;

        if (type === "movie") {
            const tmdbId = await toTmdbId("movie", baseId);
            if (!tmdbId) return res.json({ streams: [] });
            embedUrl = `https://cinesrc.st/embed/movie/${tmdbId}`;
            key = `m:${tmdbId}`;
        } else if (type === "series") {
            if (parts.length < 3) return res.json({ streams: [] });
            const s = parts[parts.length - 2], e = parts[parts.length - 1];
            const tmdbId = await toTmdbId("series", baseId);
            if (!tmdbId) return res.json({ streams: [] });
            embedUrl = `https://cinesrc.st/embed/tv/${tmdbId}?s=${s}&e=${e}&autoplay=true`;
            key = `s:${tmdbId}:${s}:${e}`;
        } else {
            return res.json({ streams: [] });
        }

        const videoUrl = await resolveStream(embedUrl, key);
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        if (!videoUrl) {
            console.log(`[${elapsed}s] MISS ${key} -> externalUrl`);
            return res.json({ streams: [{ externalUrl: embedUrl, title: "CineSrc (web)" }] });
        }
        console.log(`[${elapsed}s] OK ${key} -> ${videoUrl.slice(0, 80)}...`);
        res.json({ streams: [{ url: videoUrl, title: "Lecture Auto CineSrc", behaviorHints: { bingeGroup: key } }] });
    } catch (e) {
        console.error("[stream] error:", e.message);
        res.json({ streams: [] });
    }
});

app.listen(PORT, () => console.log(`[server] listening on ${PORT}`));
