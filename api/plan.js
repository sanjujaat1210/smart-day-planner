// Serverless function: /api/plan?location=Parramatta&date=2026-12-05
// Combines 3 Open-Meteo services (geocoding, forecast, air quality) into one response.
// Open-Meteo's free tier needs no API key. If you swap in a keyed API,
// read it with process.env.MY_KEY and never hard-code it.

const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';
const AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';

const TIMEOUT_MS = 6000;           // per upstream call
const CACHE_TTL_MS = 10 * 60 * 1000;
const RATE_LIMIT = 30;             // requests per IP per minute
const MAX_FORECAST_DAYS = 15;

const cache = new Map();           // simple in-memory cache (per warm instance)
const hits = new Map();            // simple in-memory rate limiter

const WEATHER_CODES = {
  0: 'Clear sky', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
  80: 'Rain showers', 81: 'Heavy showers', 82: 'Violent showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Severe thunderstorm with hail'
};

// ---------- helpers ----------
async function fetchJson(url, ms = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'timeout' : e.message);
  } finally {
    clearTimeout(timer);
  }
}

function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < 60000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE_LIMIT;
}

function validateLocation(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  if (v.length < 2 || v.length > 60) return null;
  if (!/^[\p{L}\p{N}\s.,'\-]+$/u.test(v)) return null;
  return v;
}

function validateDate(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(raw + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return null;
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
  const diff = Math.round((d - today) / 86400000);
  return diff >= -1 && diff <= MAX_FORECAST_DAYS ? raw : null;
}

const round1 = n => (typeof n === 'number' ? Math.round(n * 10) / 10 : null);

function aqiLabel(aqi) {
  if (aqi == null) return 'Unknown';
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Moderate';
  if (aqi <= 150) return 'Unhealthy for sensitive groups';
  return 'Unhealthy';
}

// Transparent rule-based suitability (each rule is shown to the user)
function suitability(w, a) {
  let penalty = 0;
  const reasons = [];
  if (w) {
    if (w.tempMax > 35 || w.tempMin < 5) { penalty += 2; reasons.push('Extreme temperature'); }
    else if (w.tempMax > 30 || w.tempMax < 12) { penalty += 1; reasons.push('Uncomfortable temperature'); }
    if (w.rainChance >= 70) { penalty += 2; reasons.push('High chance of rain'); }
    else if (w.rainChance >= 40) { penalty += 1; reasons.push('Possible rain'); }
    if (w.windMax >= 40) { penalty += 2; reasons.push('Strong wind'); }
    else if (w.windMax >= 25) { penalty += 1; reasons.push('Breezy conditions'); }
    if (w.uvMax >= 11) { penalty += 2; reasons.push('Extreme UV'); }
    else if (w.uvMax >= 8) { penalty += 1; reasons.push('Very high UV'); }
  }
  if (a && a.aqiMax != null) {
    if (a.aqiMax > 100) { penalty += 2; reasons.push('Poor air quality'); }
    else if (a.aqiMax > 50) { penalty += 1; reasons.push('Moderate air quality'); }
  }
  const rating = penalty === 0 ? 'Good' : penalty <= 2 ? 'Fair' : 'Poor';
  const text = {
    Good: 'Conditions look good for outdoor activities.',
    Fair: 'Outdoor plans are possible, but take care.',
    Poor: 'Consider an indoor plan or another day.'
  }[rating];
  return { rating, text, reasons, note: 'Rule-based guide from forecast data, not professional advice.' };
}

// ---------- upstream calls ----------
async function geocode(name) {
  const url = `${GEO_URL}?name=${encodeURIComponent(name)}&count=1&language=en&format=json`;
  const data = await fetchJson(url);
  const r = data && data.results && data.results[0];
  if (!r) return null;
  return {
    name: r.name, region: r.admin1 || '', country: r.country || '',
    lat: r.latitude, lon: r.longitude, timezone: r.timezone || 'auto'
  };
}

async function getWeather(loc, date) {
  const daily = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,uv_index_max';
  const url = `${WEATHER_URL}?latitude=${loc.lat}&longitude=${loc.lon}&daily=${daily}&timezone=auto&start_date=${date}&end_date=${date}`;
  const d = (await fetchJson(url)).daily;
  if (!d || !d.time || !d.time.length) return null;
  return {
    summary: WEATHER_CODES[d.weather_code[0]] || 'Unknown',
    tempMax: round1(d.temperature_2m_max[0]),
    tempMin: round1(d.temperature_2m_min[0]),
    rainChance: d.precipitation_probability_max[0],
    rainMm: round1(d.precipitation_sum[0]),
    windMax: round1(d.wind_speed_10m_max[0]),
    uvMax: round1(d.uv_index_max[0])
  };
}

async function getAir(loc, date) {
  const url = `${AIR_URL}?latitude=${loc.lat}&longitude=${loc.lon}&hourly=us_aqi,pm2_5&timezone=auto&start_date=${date}&end_date=${date}`;
  const h = (await fetchJson(url)).hourly;
  if (!h || !h.time) return null;
  const aqi = (h.us_aqi || []).filter(v => typeof v === 'number');
  const pm = (h.pm2_5 || []).filter(v => typeof v === 'number');
  if (!aqi.length) return null; // empty response (date outside air-quality forecast range)
  return {
    aqiMax: Math.max(...aqi),
    label: aqiLabel(Math.max(...aqi)),
    pm25Avg: round1(pm.reduce((s, v) => s + v, 0) / (pm.length || 1))
  };
}

// ---------- handler ----------
module.exports = async function handler(req, res) {
  const started = Date.now();
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'local';
  if (rateLimited(ip)) {
    console.log(JSON.stringify({ event: 'rate_limited' }));
    return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
  }

  const location = validateLocation((req.query || {}).location);
  const date = validateDate((req.query || {}).date);
  if (!location) return res.status(400).json({ error: 'Enter a suburb or postcode (2-60 letters or numbers).' });
  if (!date) return res.status(400).json({ error: `Choose a date from yesterday up to ${MAX_FORECAST_DAYS} days ahead.` });

  const key = `${location.toLowerCase()}|${date}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < CACHE_TTL_MS) {
    res.setHeader('Cache-Control', 's-maxage=600');
    return res.status(200).json({ ...hit.body, cached: true });
  }

  let loc;
  try {
    loc = await geocode(location);
  } catch (e) {
    console.log(JSON.stringify({ event: 'geocode_failed', reason: e.message }));
    return res.status(502).json({ error: 'The location service is not responding. Please try again shortly.' });
  }
  if (!loc) return res.status(404).json({ error: `No place found in Australia for "${location}". Check the spelling or try a postcode.` });

  // Call both data APIs in parallel; one failing must not break the other.
  const [wRes, aRes] = await Promise.allSettled([getWeather(loc, date), getAir(loc, date)]);
  const weather = wRes.status === 'fulfilled' ? wRes.value : null;
  const air = aRes.status === 'fulfilled' ? aRes.value : null;

  const warnings = [];
  if (wRes.status === 'rejected') warnings.push('Weather data is unavailable right now (' + wRes.reason.message + ').');
  else if (!weather) warnings.push('No weather data was returned for this date.');
  if (aRes.status === 'rejected') warnings.push('Air-quality data is unavailable right now (' + aRes.reason.message + ').');
  else if (!air) warnings.push('No air-quality data is available for this date (forecast range is shorter).');

  console.log(JSON.stringify({
    event: 'plan', weather: wRes.status, air: aRes.status, ms: Date.now() - started
  }));

  if (!weather && !air) {
    return res.status(502).json({ error: 'Both data services are unavailable. Please try again later.', warnings });
  }

  const body = {
    location: loc, date, weather, air, warnings,
    suitability: suitability(weather, air),
    attribution: 'Weather and air-quality data by Open-Meteo.com (CC BY 4.0). Map data (c) OpenStreetMap contributors.',
    cached: false
  };
  if (!warnings.length) cache.set(key, { t: Date.now(), body }); // only cache complete results
  res.setHeader('Cache-Control', 's-maxage=600');
  return res.status(200).json(body);
};
