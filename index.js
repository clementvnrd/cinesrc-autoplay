   const { addonBuilder, serveHTTP } = require("stremio-addon-sdk");

   const builder = new addonBuilder({
       id: "org.cinesrc.autoplay",
       version: "1.0.0",
       name: "CineSrc Auto-Play",
       description: "Lecture automatique via cinesrc.st sans choix de source",
       resources: ["stream"],
       types: ["movie", "series"],
       idPrefixes: ["tmdb"],
      catalogs: []
   });

   builder.defineStreamHandler(async ({ type, id }) => {
       try {
           const parts = id.split(":");
           const tmdbId = parts[1]; 
           let url = "";

           if (type === "movie") {
               url = `https://cinesrc.st/embed/movie/${tmdbId}`;
           } else if (type === "series" && parts.length >= 4) {
               const season = parts[2];
               const episode = parts[3];
               url = `https://cinesrc.st/embed/tv/${tmdbId}?s=${season}&e=${episode}&autoplay=true`;
           } else {
               return { streams: [] };
           }

           // On renvoie UN SEUL lien. Fusion le lancera automatiquement.
           return {
               streams: [{
                   url: url,
                   title: "Lecture Auto CineSrc"
               }]
           };
       } catch (e) {
           return { streams: [] };
       }
   });

   // Démarrage du serveur compatible avec Render
   const port = process.env.PORT || 8080;
   serveHTTP(builder.getInterface(), { port });
