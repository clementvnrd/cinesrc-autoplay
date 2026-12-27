const { addonBuilder, serveHTTP } = require("stremio-addon-sdk");

const builder = new addonBuilder({
    id: "org.cinesrc.autoplay",
    version: "1.0.1",
    name: "CineSrc Auto-Play",
    description: "Lecture automatique via cinesrc.st sans choix de source",
    resources: ["stream"],
    types: ["movie", "series"],
    idPrefixes: ["tt", "tmdb"],
    catalogs: []
});

const tmdbCache = new Map();

// Convertit un id IMDb (tt...) en id TMDB via Cinemeta (sans clé API)
async function toTmdbId(type, baseId) {
    if (!baseId.startsWith("tt")) return baseId;
    if (tmdbCache.has(baseId)) return tmdbCache.get(baseId);
    try {
        const res = await fetch(`https://v3-cinemeta.strem.io/meta/${type}/${baseId}.json`);
        const meta = (await res.json()).meta || {};
        const tmdbId = meta.moviedb_id || meta.tmdb_id;
        if (tmdbId) tmdbCache.set(baseId, String(tmdbId));
        return tmdbId ? String(tmdbId) : null;
    } catch (e) {
        return null;
    }
}

builder.defineStreamHandler(async ({ type, id }) => {
    try {
        let parts = id.split(":");
        if (parts[0] === "tmdb") parts = parts.slice(1);
        const baseId = parts[0];
        let url;

        if (type === "movie") {
            const tmdbId = await toTmdbId("movie", baseId);
            if (!tmdbId) return { streams: [] };
            url = `https://cinesrc.st/embed/movie/${tmdbId}`;
        } else {
            if (parts.length < 3) return { streams: [] };
            const season = parts[parts.length - 2];
            const episode = parts[parts.length - 1];
            const tmdbId = await toTmdbId("series", baseId);
            if (!tmdbId) return { streams: [] };
            url = `https://cinesrc.st/embed/tv/${tmdbId}?s=${season}&e=${episode}&autoplay=true`;
        }

        return {
            streams: [{
                externalUrl: url,
                title: "Lecture Auto CineSrc"
            }]
        };
    } catch (e) {
        return { streams: [] };
    }
});

const port = process.env.PORT || 8080;
serveHTTP(builder.getInterface(), { port });
