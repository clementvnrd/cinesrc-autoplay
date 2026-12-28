const express = require("express");
const { chromium } = require("playwright");

const app = express();
const PORT = process.env.PORT || 10000;

const MANIFEST = {
    id: "org.cinesrc.autoplay",
    version: "4.0.0",
    name: "CineSrc Auto-Play",
    description: "Multi-source HLS resolver for Apple TV/Mado - one click, zero choice",
    resources: ["stream"],
    types: ["movie", "series"],
    idPrefixes: ["tt", "tmdb"],
    catalogs: []
};

const streamCache = new Map();
const CACHE_MS = 24 * 60 * 60 * 1000;

let queue = Promise.resolve();
function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
}

let browserP = null;
async function getBrowser() {
    if (!browserP || !browserP.isConnected()) {
        console.log("[browser] launching...");
        browserP = chromium.launch({
            headless: true,
            args: [
                "--no-sandbox", "--disable-setuid-sandbox",
                "--disable-dev-shm-usage", "--disable-gpu",
                "--disable-blink-features=AutomationControlled"
            ]
        }).catch(e => { browserP = null; throw e; });
    }
    return browserP;
}
getBrowser().then(() => console.log("[browser] ready")).catch(() => {});

const tmdbCache = new Map();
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

const SOURCES = [
    {
        name: "VidSrc",
        async resolve(tmdbId, type, season, episode) {
            if (type === "movie") return `https://vidsrc.to/embed/movie/${tmdbId}`;
            return `https://vidsrc.to/embed/tv/${tmdbId}/${season}/${episode}`;
        }
    },
    {
        name: "2embed",
        async resolve(tmdbId, type, season, episode) {
            if (type === "movie") return `https://www.2embed.cc/embed/${tmdbId}`;
            return `https://www.2embed.cc/embedtvfull/${tmdbId}&s=${season}&e=${episode}`;
        }
    },
    {
        name: "SuperEmbed",
        async resolve(tmdbId, type, season, episode) {
            if (type === "movie") return `https://multiembed.mov/?video_id=${tmdbId}&tmdb=1`;
            return `https://multiembed.mov/?video_id=${tmdbId}&tmdb=1&s=${season}&e=${episode}`;
        }
    }
];

async function extractStreamUrl(embedUrl, timeoutMs = 25000) {
    const browser = await getBrowser();
    const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    });
    await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });
    const page = await context.newPage();
    let found = null;

    page.on("response", (resp) => {
        if (found) return;
        const u = resp.url();
        const ct = (resp.headers() || {})["content-type"] || "";
        if (/\.(m3u8|mp4|ts|m4s)/i.test(u) || /mpegurl|video\/mp4/i.test(ct)) {
            found = u;
            console.log(`[extract] FOUND: ${u.slice(0, 120)}`);
        }
    });

    try {
        await page.goto(embedUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        for (let i = 0; i < 20 && !found; i++) await page.waitForTimeout(1000);
    } catch (e) {
        console.log(`[extract] timeout/error on ${embedUrl.slice(0, 80)}: ${e.message}`);
    } finally {
        await context.close().catch(() => {});
    }
    return found;
}

async function resolveWithFallback(tmdbId, type, season, episode) {
    const cacheKey = `${type}:${tmdbId}${season ? `:${season}:${episode}` : ""}`;
    const cached = streamCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_MS) {
        console.log(`[cache] HIT ${cacheKey}`);
        return cached.url;
    }

    console.log(`[resolve] Testing sources for ${cacheKey}...`);
    for (const source of SOURCES) {
        try {
            const embedUrl = await source.resolve(tmdbId, type, season, episode);
            console.log(`[source] Trying ${source.name}: ${embedUrl.slice(0, 80)}`);
            const streamUrl = await extractStreamUrl(embedUrl);
            if (streamUrl) {
                console.log(`[success] ${source.name} returned valid stream`);
                streamCache.set(cacheKey, { url: streamUrl, ts: Date.now() });
                return streamUrl;
            }
            console.log(`[fail] ${source.name} returned no stream, trying next...`);
        } catch (e) {
            console.log(`[error] ${source.name} failed: ${e.message}`);
        }
    }
    console.log(`[fail] All sources exhausted for ${cacheKey}`);
    return null;
}

app.get("/manifest.json", (req, res) => res.json(MANIFEST));

app.get("/health", async (req, res) => {
    let browserOk = false;
    try { browserOk = (await getBrowser()).isConnected(); } catch {}
    res.json({ ok: true, browser: browserOk, cacheSize: streamCache.size, sources: SOURCES.map(s => s.name), ts: new Date().toISOString() });
});

app.get("/stream/:type/:id.json", async (req, res) => {
    const t0 = Date.now();
    try {
        const { type, id } = req.params;
        let parts = id.split(":");
        if (parts[0] === "tmdb") parts = parts.slice(1);
        const baseId = parts[0];
        let tmdbId, season, episode;

        if (type === "movie") {
            tmdbId = await toTmdbId("movie", baseId);
            if (!tmdbId) return res.json({ streams: [] });
            season = episode = null;
        } else if (type === "series") {
            if (parts.length < 3) return res.json({ streams: [] });
            season = parts[parts.length - 2];
            episode = parts[parts.length - 1];
            tmdbId = await toTmdbId("series", baseId);
            if (!tmdbId) return res.json({ streams: [] });
        } else {
            return res.json({ streams: [] });
        }

        const streamUrl = await enqueue(() => resolveWithFallback(tmdbId, type, season, episode));
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

        if (!streamUrl) {
            console.log(`[${elapsed}s] FAIL ${type}/${id}`);
            return res.json({ streams: [] });
        }
        console.log(`[${elapsed}s] OK ${type}/${id} -> ${streamUrl.slice(0, 80)}`);
        res.json({ streams: [{ url: streamUrl, title: "Auto-Play", behaviorHints: { bingeGroup: `${type}:${tmdbId}` } }] });
    } catch (e) {
        console.error("[stream] error:", e.message);
        res.json({ streams: [] });
    }
});

app.listen(PORT, () => console.log(`[server] listening on ${PORT}`));
