# Smart Day Planner (ICT905 Assessment 1)

Cloud mashup: Open-Meteo Geocoding + Forecast + Air Quality, Leaflet/OpenStreetMap map,
served as a static frontend plus one serverless function (api/plan.js).

## Run locally
    node server.js        # needs Node 18+
    open http://localhost:3000

## Deploy (Vercel)
1. Push this folder to a GitHub repo.
2. vercel.com > Add New Project > import the repo > Framework: Other > Deploy.
3. No environment variables are needed for Open-Meteo. If you add a keyed API, set it in
   Project Settings > Environment Variables and read it via process.env.

## Structure
    api/plan.js        serverless function (validation, API calls, cache, rate limit, rule engine)
    public/            static frontend (index.html, style.css, script.js)
    server.js          local dev server that mimics Vercel routing
