const form = document.getElementById('form');
const locInput = document.getElementById('location');
const dateInput = document.getElementById('date');
const goBtn = document.getElementById('go');
const statusEl = document.getElementById('status');
const results = document.getElementById('results');

let map, marker;

// Date picker limits: yesterday .. +15 days
function iso(d) { return d.toISOString().slice(0, 10); }
const now = new Date();
dateInput.value = iso(now);
dateInput.min = iso(new Date(now.getTime() - 86400000));
dateInput.max = iso(new Date(now.getTime() + 15 * 86400000));

function setStatus(msg, isError) {
  statusEl.textContent = msg;
  statusEl.className = isError ? 'error' : '';
}

function validate(location, date) {
  const v = location.trim();
  if (v.length < 2) return 'Enter at least 2 characters for the suburb or postcode.';
  if (v.length > 60) return 'That location is too long. Use 60 characters or fewer.';
  if (!/^[\p{L}\p{N}\s.,'\-]+$/u.test(v)) return 'Use only letters, numbers, spaces and basic punctuation.';
  if (!date) return 'Choose a date.';
  if (date < dateInput.min || date > dateInput.max) return 'Choose a date within the next 15 days.';
  return null;
}

function show(v) { return v === null || v === undefined ? 'n/a' : v; }

function card(label, value) {
  const c = document.createElement('div');
  c.className = 'card';
  const k = document.createElement('div'); k.className = 'k'; k.textContent = label;
  const v = document.createElement('div'); v.className = 'v'; v.textContent = value;
  c.append(k, v);
  return c;
}

function render(d) {
  const placeName = [d.location.name, d.location.region, d.location.country].filter(Boolean).join(', ');
  const verdict = document.getElementById('verdict');
  verdict.className = 'verdict ' + d.suitability.rating;
  document.getElementById('verdictTitle').textContent = d.suitability.rating + ' for outdoor plans in ' + placeName;
  document.getElementById('verdictText').textContent = d.suitability.text;

  const reasons = document.getElementById('reasons');
  reasons.replaceChildren(...d.suitability.reasons.map(r => { const li = document.createElement('li'); li.textContent = r; return li; }));

  const cards = document.getElementById('cards');
  cards.replaceChildren();
  if (d.weather) {
    cards.append(
      card('Conditions', d.weather.summary),
      card('Temperature', show(d.weather.tempMin) + ' to ' + show(d.weather.tempMax) + ' \u00B0C'),
      card('Chance of rain', show(d.weather.rainChance) + '%'),
      card('Wind (max)', show(d.weather.windMax) + ' km/h'),
      card('UV index (max)', show(d.weather.uvMax))
    );
  }
  if (d.air) {
    cards.append(
      card('Air quality (US AQI)', d.air.aqiMax + ' - ' + d.air.label),
      card('PM2.5 average', show(d.air.pm25Avg) + ' \u00B5g/m\u00B3')
    );
  }

  const warnings = document.getElementById('warnings');
  warnings.replaceChildren(...d.warnings.map(w => { const li = document.createElement('li'); li.textContent = w; return li; }));
  document.getElementById('note').textContent = d.suitability.note + (d.cached ? ' (cached result)' : '');
  document.getElementById('attribution').textContent = d.attribution;

  results.hidden = false;
  drawMap(d.location.lat, d.location.lon, placeName);
}

function drawMap(lat, lon, title) {
  const mapEl = document.getElementById('map');
  if (typeof L === 'undefined') { mapEl.textContent = 'Map could not load. Check your connection.'; return; }
  if (!map) {
    map = L.map('map').setView([lat, lon], 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
  } else {
    map.setView([lat, lon], 12);
  }
  if (marker) marker.remove();
  marker = L.marker([lat, lon]).addTo(map).bindPopup(title).openPopup();
  setTimeout(() => map.invalidateSize(), 50); // fixes grey map when container was hidden
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const location = locInput.value;
  const date = dateInput.value;
  const problem = validate(location, date);
  if (problem) { setStatus(problem, true); results.hidden = true; return; }

  goBtn.disabled = true;
  setStatus('Loading conditions...');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const q = new URLSearchParams({ location: location.trim(), date });
    const r = await fetch('/api/plan?' + q, { signal: ctrl.signal });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      results.hidden = true;
      setStatus(data.error || 'Something went wrong. Please try again.', true);
      return;
    }
    render(data);
    setStatus('');
  } catch (err) {
    results.hidden = true;
    setStatus(err.name === 'AbortError'
      ? 'The request took too long. Please try again.'
      : 'Could not reach the server. Check your connection and try again.', true);
  } finally {
    clearTimeout(timer);
    goBtn.disabled = false;
  }
});
