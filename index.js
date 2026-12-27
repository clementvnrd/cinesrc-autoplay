const { addonBuilder, serveHTTP } = require("stremio-addon-sdk");
const { chromium } = require("playwright");

const app = express();
const PORT = process.env.PORT || 10000;

const MANIFEST = {
    id: "org.cinesrc.autoplay",
    version: "3.2.0",
    name: "CineSrc Auto-Play",
    description: "Lecture automatique via cinesrc.st sans choix de source",
    resources: ["stream"],
    types: ["movie", "series"],
    idPrefixes: ["tt", "tmdb"],
    catalogs: []
};

const tmdbCache = new Map();
const urlCache = new Map();
const CACHE_MS = 10 * 60 * 1000;

async function toTmdbId(type, baseId) {
    if (!baseId.startsWith("tt")) return baseId;
    if (tmdbCache.has(baseId)) return tmdbCache.get(baseId);
    try {
        const res = await fetch(`https://v3-cinemeta.strem.io/meta/${type}/${baseId}.json`);
        const meta = (await res.json()).meta || {};
        const tmdbId = meta.moviedb_id || meta.tmdb_id;
        if (tmdbId) tmdbCache.set(baseId, String(tmdbId));
        return tmdbId ? String(tmdbId) : null;
    } catch (e) { return null; }
}

let browser = null;
let queue = Promise.resolve();

async function getBrowser() {
    if (!browser) {
        browser = await chromium.launch({
            headless: true,
            args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
                   "--disable-gpu", "--disable-blink-features=AutomationControlled"]
        });
    }
    return browser;
}

function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
}

async function resolveViaBrowser(embedUrl) {
    const b = await getBrowser();
    const context = await b.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    });
    await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });
    const page = await context.newPage();
    let found = null;
    page.on("response", (resp) => {
        const u = resp.url();
        const ct = (resp.headers() || {})["content-type"] || "";
        if (!found && (u.includes(".m3u8") || ct.includes("mpegurl") || u.includes(".mp4"))) {
            found = u;
        }
    });
    try {
        await page.goto(embedUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
        for (let i = 0; i < 20 && !found; i++) await page.waitForTimeout(1000);
    } finally {
        await context.close().catch(() => {});
    }
    return found;
}

async function resolveStream(embedUrl, cacheKey) {
    const hit = urlCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_MS) return hit.url;
    const url = await enqueue(() => resolveViaBrowser(embedUrl));
    if (url) urlCache.set(cacheKey, { url, ts: Date.now() });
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
        let embedUrl, cacheKey;

        if (type === "movie") {
            const tmdbId = await toTmdbId("movie", baseId);
            if (!tmdbId) return { streams: [] };
            embedUrl = `https://cinesrc.st/embed/movie/${tmdbId}`;
            cacheKey = `m:${tmdbId}`;
        } else {
            if (parts.length < 3) return { streams: [] };
            const season = parts[parts.length - 2];
            const episode = parts[parts.length - 1];
            const tmdbId = await toTmdbId("series", baseId);
            if (!tmdbId) return { streams: [] };
            embedUrl = `https://cinesrc.st/embed/tv/${tmdbId}?s=${season}&e=${episode}&autoplay=true`;
            cacheKey = `s:${tmdbId}:${season}:${episode}`;
        }

        const videoUrl = await resolveStream(embedUrl, cacheKey);
        if (!videoUrl) {
            return { streams: [{ externalUrl: embedUrl, title: "CineSrc (web)" }] };
        }
        return {
            streams: [{
                url: videoUrl,
                title: "Lecture Auto CineSrc",
                behaviorHints: { bingeGroup: cacheKey }
            }]
        };
    } catch (e) {
        console.error("[stream] error:", e.message);
        res.json({ streams: [] });
    }
});

const port = process.env.PORT || 10000;
serveHTTP(builder.getInterface(), { port });
